use aes::Aes192;
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use cbc::cipher::{block_padding::Pkcs7, BlockEncryptMut, KeyIvInit};
use get_if_addrs::{get_if_addrs, IfAddr};
use ftp::{types::FileType, FtpStream};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use ssh2::{FileStat, Session, Sftp};
use tauri::Emitter;
use std::{
    fs::{self, File},
    io::{Read, Write},
    net::{Ipv4Addr, TcpStream, UdpSocket},
    path::Path,
    time::{Duration, Instant},
};

const CLIENT_PORT: u16 = 37012;
const BROADCAST_TARGET: &str = "255.255.255.255:37020";
const MULTICAST_REQUEST: (Ipv4Addr, u16) = (Ipv4Addr::new(239, 255, 255, 100), 37010);
const MULTICAST_REPLY: (Ipv4Addr, u16) = (Ipv4Addr::new(239, 255, 255, 99), 37011);
const PROTOCOL_VERSION: &str = "V1.0";
const SSH_USER: &str = "root";
const SSH_UPGRADE_DIR: &str = "/data/upgrade";
type Aes192CbcEnc = cbc::Encryptor<Aes192>;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DeviceNetwork {
    ip: String,
    mac: String,
    r#type: String,
    dhcp: Option<bool>,
    netmask: String,
    gateway: String,
    dns: Vec<String>,
    if_name: String,
    status: Option<Value>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DeviceInfo {
    version: String,
    ip: String,
    mac: String,
    devsn: String,
    devtype: i64,
    devinfo: String,
    software: String,
    port: u16,
    pass_enabled: Option<bool>,
    device_model: String,
    cp: String,
    factory_test: Option<bool>,
    security_questions: Option<bool>,
    networks: Vec<DeviceNetwork>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct NetworkAdapter {
    name: String,
    display_name: Option<String>,
    ip: String,
    netmask: String,
    broadcast: String,
}

#[derive(Debug, Deserialize)]
struct UpgradeRequest {
    version: String,
    device_ip: String,
    device_port: u16,
    devsn: String,
    devtype: i64,
    mac: String,
    file_path: String,
    #[serde(default)]
    password: String,
    #[serde(default)]
    ssh_password: Option<String>,
    #[serde(default)]
    ssh_port: String,
    #[serde(default)]
    package_type: Option<String>,
    #[serde(default)]
    force_upgrade: bool,
    #[serde(default = "default_upgrade_method")]
    method: String,
}

fn default_upgrade_method() -> String {
    "ssh".into()
}

#[derive(Debug, Serialize)]
struct UpgradeResult {
    bytes_sent: u64,
    md5: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct UpgradeProgress {
    device_key: String,
    stage: String,
    percent: u8,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LogDownloadRequest {
    #[serde(default)]
    ip: String,
    #[serde(default)]
    devsn: String,
    #[serde(default)]
    password: String,
    #[serde(default)]
    ssh_password: Option<String>,
    #[serde(default)]
    ssh_port: String,
    #[serde(default)]
    destination: String,
    // Older UI builds sent `include_records`; accept both spellings so an out-of-sync
    // frontend can never break the IPC call before the command body runs.
    #[serde(default, alias = "include_records")]
    include_records: bool,
}

/// Build the log download request from either payload shape:
/// `{ request: {...} }` (current UI) or flat top-level arguments (older UI builds).
fn resolve_log_download_request(
    request: Option<LogDownloadRequest>,
    ip: Option<String>,
    devsn: Option<String>,
    password: Option<String>,
    destination: Option<String>,
    include_records: Option<bool>,
) -> LogDownloadRequest {
    request.unwrap_or_else(|| LogDownloadRequest {
        ip: ip.unwrap_or_default(),
        devsn: devsn.unwrap_or_default(),
        password: password.unwrap_or_default(),
        ssh_password: None,
        ssh_port: String::new(),
        destination: destination.unwrap_or_default(),
        include_records: include_records.unwrap_or(false),
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LogDownloadResult {
    saved_path: String,
    files_downloaded: u64,
    bytes_downloaded: u64,
    method: String,
}

#[derive(Default)]
struct DownloadStats {
    files: u64,
    bytes: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeviceActionRequest {
    ip: String,
    action: String,
    #[serde(default)]
    password: String,
    #[serde(default)]
    old_password: String,
    #[serde(default)]
    new_password: String,
    #[serde(default)]
    reset_all: bool,
    #[serde(default)]
    dhcp: bool,
    #[serde(default)]
    new_ip: String,
    #[serde(default)]
    netmask: String,
    #[serde(default)]
    gateway: String,
    #[serde(default)]
    dns: String,
}

fn frame_json(value: &Value) -> Result<Vec<u8>, String> {
    let payload = serde_json::to_vec(value).map_err(|e| e.to_string())?;
    let length = u32::try_from(payload.len()).map_err(|_| "协议数据过大".to_string())?;
    let mut frame = Vec::with_capacity(12 + payload.len());
    frame.extend_from_slice(b"YFZN");
    frame.extend_from_slice(&[0, 0, 0, 0]);
    frame.extend_from_slice(&length.to_be_bytes());
    frame.extend_from_slice(&payload);
    Ok(frame)
}

fn parse_frame(data: &[u8]) -> Result<Value, String> {
    let payload = if data.starts_with(b"YFZN") && data.len() >= 12 {
        let declared = u32::from_be_bytes(data[8..12].try_into().unwrap()) as usize;
        if declared > data.len() - 12 {
            return Err("设备响应长度不完整".into());
        }
        &data[12..12 + declared]
    } else if let Some(start) = data.iter().position(|byte| *byte == b'{') {
        &data[start..]
    } else {
        return Err("设备响应不是有效协议数据".into());
    };
    serde_json::from_slice(payload).map_err(|e| format!("设备响应 JSON 无效: {e}"))
}

fn parse_discovery_frame(data: &[u8]) -> Result<Value, String> {
    parse_frame(data).or_else(|error| {
        // Some V1.1 discovery replies report the header size (12) instead of
        // the JSON payload size. UDP preserves the full datagram boundary.
        if data.starts_with(b"YFZN") && data.len() > 12 {
            serde_json::from_slice(&data[12..]).map_err(|_| error)
        } else {
            Err(error)
        }
    })
}

fn discovery_bool(value: Option<&Value>) -> Option<bool> {
    match value? {
        Value::Bool(flag) => Some(*flag),
        Value::Number(number) => match number.as_i64()? {
            0 => Some(false),
            1 => Some(true),
            _ => None,
        },
        Value::String(text) => match text.to_ascii_lowercase().as_str() {
            "true" | "1" => Some(true),
            "false" | "0" => Some(false),
            _ => None,
        },
        _ => None,
    }
}

fn discovery_text(value: &Value, key: &str) -> String {
    value.get(key).and_then(Value::as_str).unwrap_or_default().to_owned()
}

fn discovery_network(value: &Value) -> DeviceNetwork {
    DeviceNetwork {
        ip: discovery_text(value, "ip"),
        mac: discovery_text(value, "mac"),
        r#type: discovery_text(value, "type"),
        dhcp: discovery_bool(value.get("isDHCPMode")),
        netmask: discovery_text(value, "netmask"),
        gateway: discovery_text(value, "gateway"),
        dns: value.get("dns").and_then(Value::as_array).into_iter().flatten()
            .filter_map(Value::as_str).filter(|dns| !dns.trim().is_empty()).map(str::to_owned).collect(),
        if_name: discovery_text(value, "ifName"),
        status: value.get("status").filter(|status| !status.is_null()).cloned(),
    }
}

fn discovery_device(value: &Value, source_ip: &str) -> DeviceInfo {
    let data = value.get("data").unwrap_or(&Value::Null);
    let mut networks: Vec<DeviceNetwork> = data.get("networks").and_then(Value::as_array)
        .into_iter().flatten().filter(|network| network.is_object()).map(discovery_network).collect();
    let reported_ip = discovery_text(value, "devip");
    let ip = if reported_ip.is_empty() { source_ip.to_owned() } else { reported_ip };
    // V1.x responses can carry network fields directly in data.
    if networks.is_empty() && ["isDHCPMode", "netmask", "gateway", "dns", "mac"].iter().any(|key| data.get(key).is_some()) {
        let mut network = discovery_network(data);
        network.ip = ip.clone();
        networks.push(network);
    }
    let mac = [discovery_text(value, "mac"), networks.iter().find(|network| network.ip == ip)
        .map(|network| network.mac.clone()).unwrap_or_default(), discovery_text(data, "mac")]
        .into_iter().find(|mac| !mac.is_empty()).unwrap_or_default();
    let device_model = [discovery_text(value, "deviceModel"), discovery_text(data, "deviceModel")]
        .into_iter().find(|model| !model.trim().is_empty()).unwrap_or_default();
    let devsn = [discovery_text(value, "devsn"), discovery_text(data, "devsn")]
        .into_iter().find(|sn| !sn.is_empty()).unwrap_or_default();
    DeviceInfo {
        version: value.get("version").and_then(Value::as_str).unwrap_or(PROTOCOL_VERSION).to_owned(),
        ip, mac, devsn,
        devtype: value.get("devtype").and_then(|v| v.as_i64().or_else(|| v.as_str()?.parse().ok())).unwrap_or_default(),
        devinfo: discovery_text(data, "devinfo"),
        software: discovery_text(data, "software"),
        port: data.get("port").and_then(Value::as_u64).and_then(|v| u16::try_from(v).ok()).unwrap_or(37020),
        pass_enabled: discovery_bool(data.get("passenable")),
        device_model,
        cp: discovery_text(data, "cp"),
        factory_test: discovery_bool(data.get("factoryTest")),
        security_questions: discovery_bool(data.get("issues").and_then(|issues| issues.get("enable"))),
        networks,
    }
}

fn clip_text(text: &str, max_chars: usize) -> String {
    let mut clipped: String = text.chars().take(max_chars).collect();
    if text.chars().count() > max_chars {
        clipped.push('…');
    }
    clipped
}

fn command_label(cmd: i64) -> &'static str {
    match cmd {
        101 => "搜索设备(cmd 101)",
        103 => "开启数据接收(cmd 103)",
        104 => "结束数据推送(cmd 104)",
        105 => "下发升级命令(cmd 105)",
        _ => "设备命令",
    }
}

fn command_context(value: &Value) -> String {
    let cmd = value.get("cmd").and_then(Value::as_i64).unwrap_or_default();
    let ip = value.get("devip").and_then(Value::as_str).unwrap_or_default();
    let sn = value.get("devsn").and_then(Value::as_str).unwrap_or_default();
    if ip.is_empty() && sn.is_empty() {
        return command_label(cmd).to_string();
    }
    let identity = if sn.is_empty() { ip.to_string() } else { format!("{ip} (SN {sn})") };
    format!("{} 目标 {identity}", command_label(cmd))
}

fn errcode_text(response: &Value) -> String {
    match response.get("errcode") {
        Some(Value::Number(number)) => number.to_string(),
        Some(Value::String(text)) => text.clone(),
        Some(other) => other.to_string(),
        None => "缺失".to_string(),
    }
}

fn errcode_is_ok(response: &Value) -> bool {
    match response.get("errcode") {
        Some(Value::Number(number)) => number.as_f64() == Some(0.0),
        Some(Value::String(text)) => text.trim() == "0",
        _ => false,
    }
}

/// Keep the device's own error message instead of reducing it to a bare code.
fn response_error_detail(response: &Value) -> String {
    let mut parts = vec![format!("设备返回错误码 {}", errcode_text(response))];
    let mut device_message: Option<String> = None;
    for key in ["msg", "errmsg", "message", "error", "errdesc", "description", "result"] {
        if let Some(text) = response.get(key).and_then(Value::as_str) {
            if !text.trim().is_empty() {
                device_message = Some(format!("{key}={}", clip_text(text.trim(), 200)));
                break;
            }
        }
    }
    if device_message.is_none() {
        if let Some(data) = response.get("data") {
            for key in ["msg", "errmsg", "message", "error", "errdesc"] {
                if let Some(text) = data.get(key).and_then(Value::as_str) {
                    if !text.trim().is_empty() {
                        device_message = Some(format!("data.{key}={}", clip_text(text.trim(), 200)));
                        break;
                    }
                }
            }
        }
    }
    if let Some(text) = device_message {
        parts.push(text);
    }
    parts.push(format!("完整响应: {}", clip_text(&response.to_string(), 500)));
    parts.join("; ")
}

fn local_ip_for(target: &str) -> Result<String, String> {
    let socket = UdpSocket::bind("0.0.0.0:0").map_err(|e| e.to_string())?;
    socket.connect(target).map_err(|e| e.to_string())?;
    Ok(socket.local_addr().map_err(|e| e.to_string())?.ip().to_string())
}

fn base_request(host_ip: &str, request: &UpgradeRequest, cmd: i64) -> Value {
    json!({
        "version": request.version,
        "devtype": [request.devtype],
        "hostip": host_ip,
        "devip": request.device_ip,
        "mac": request.mac,
        "devsn": request.devsn,
        "pass": encrypt_password(&request.password),
        "cmd": cmd
    })
}

fn encrypt_password(password: &str) -> String {
    if password.is_empty() {
        return String::new();
    }
    let encrypted = Aes192CbcEnc::new(b"123456789qwertyasdfghjkl".into(), b"aytrewq987654321".into())
        .encrypt_padded_vec_mut::<Pkcs7>(password.as_bytes());
    BASE64.encode(BASE64.encode(encrypted).as_bytes())
}

fn is_retryable_udp_receive_error(error: &std::io::Error) -> bool {
    matches!(
        error.kind(),
        std::io::ErrorKind::WouldBlock
            | std::io::ErrorKind::TimedOut
            | std::io::ErrorKind::ConnectionReset
    ) || error.raw_os_error() == Some(10054)
}

fn bind_client_udp(ip: &str) -> Result<UdpSocket, String> {
    match UdpSocket::bind((ip, CLIENT_PORT)) {
        Ok(socket) => Ok(socket),
        Err(preferred_error)
            if matches!(
                preferred_error.kind(),
                std::io::ErrorKind::AddrInUse | std::io::ErrorKind::PermissionDenied
            ) => UdpSocket::bind((ip, 0)).map_err(|fallback_error| {
                format!(
                    "无法监听 UDP {ip}:{CLIENT_PORT}，自动端口也不可用: {preferred_error}; {fallback_error}"
                )
            }),
        Err(error) => Err(format!("无法在 {ip}:{CLIENT_PORT} 监听 UDP: {error}")),
    }
}

fn send_command_with_timeout(socket: &UdpSocket, primary_target: &str, fallback_target: &str, value: &Value, timeout: Duration) -> Result<Value, String> {
    let context = command_context(value);
    let frame = frame_json(value).map_err(|e| format!("{context} 组包失败: {e}"))?;
    socket.send_to(&frame, primary_target).map_err(|e| format!("{context} 发送命令到 {primary_target} 失败: {e}"))?;
    let fallback_at = Instant::now() + Duration::from_secs(2);
    let deadline = Instant::now() + timeout;
    let mut fallback_sent = false;
    let mut buffer = [0u8; 65535];
    loop {
        if Instant::now() >= deadline {
            return Err(format!(
                "{context} 等待设备响应超时（{:?}；已尝试 {primary_target} 和 {fallback_target}）",
                timeout
            ));
        }
        if !fallback_sent && Instant::now() >= fallback_at {
            socket.send_to(&frame, fallback_target)
                .map_err(|e| format!("{context} 发送广播回退命令到 {fallback_target} 失败: {e}"))?;
            fallback_sent = true;
        }
        match socket.recv_from(&mut buffer) {
            Ok((size, source)) => {
                let response = parse_frame(&buffer[..size])
                    .map_err(|e| format!("{context} 解析来自 {source} 的响应失败: {e}"))?;
                if response.get("cmd").and_then(Value::as_i64) != value.get("cmd").and_then(Value::as_i64) {
                    continue;
                }
                let expected_sn = value.get("devsn").and_then(Value::as_str).unwrap_or_default();
                let response_sn = response.get("devsn").and_then(Value::as_str).unwrap_or_default();
                if !expected_sn.is_empty() && response_sn != expected_sn {
                    continue;
                }
                if !errcode_is_ok(&response) {
                    return Err(format!("{context} {}", response_error_detail(&response)));
                }
                return Ok(response);
            }
            Err(e) if is_retryable_udp_receive_error(&e) => continue,
            Err(e) => return Err(format!("{context} 接收设备响应失败: {e}")),
        }
    }
}

fn send_upgrade_command(
    socket: &UdpSocket,
    primary_target: &str,
    fallback_target: &str,
    value: &Value,
    timeout: Duration,
) -> Result<Value, String> {
    let mut last_error = String::new();
    for attempt in 1..=3 {
        match send_command_with_timeout(socket, primary_target, fallback_target, value, timeout) {
            Ok(response) => return Ok(response),
            Err(error) if error.contains("设备返回错误码") => return Err(error),
            Err(error) => {
                last_error = error;
                if attempt < 3 {
                    std::thread::sleep(Duration::from_millis(500));
                }
            }
        }
    }
    Err(format!("{last_error}；命令连续重试 3 次仍失败"))
}

#[cfg(windows)]
fn adapter_details(name: &str) -> Option<(Option<String>, bool)> {
    use windows_sys::{
        core::GUID,
        Win32::NetworkManagement::{
            IpHelper::{ConvertInterfaceGuidToLuid, GetIfEntry2, MIB_IF_ROW2},
            Ndis::{IfOperStatusUp, MediaConnectStateDisconnected, NET_LUID_LH},
        },
    };

    let hex = name.trim_matches(['{', '}']).replace('-', "");
    let guid = GUID::from_u128(u128::from_str_radix(&hex, 16).ok()?);
    let mut luid = NET_LUID_LH { Value: 0 };
    let mut row = MIB_IF_ROW2::default();
    unsafe {
        if ConvertInterfaceGuidToLuid(&guid, &mut luid) != 0 {
            return None;
        }
        row.InterfaceLuid = luid;
        if GetIfEntry2(&mut row) != 0 {
            return None;
        }
    }
    let len = row.Alias.iter().position(|&unit| unit == 0).unwrap_or(row.Alias.len());
    let display_name = (len != 0).then(|| String::from_utf16_lossy(&row.Alias[..len]));
    let connected = row.OperStatus == IfOperStatusUp && row.MediaConnectState != MediaConnectStateDisconnected;
    Some((display_name, connected))
}

#[cfg(not(windows))]
fn adapter_details(name: &str) -> Option<(Option<String>, bool)> {
    Some((Some(name.to_owned()), true))
}

fn network_adapters() -> Result<Vec<NetworkAdapter>, String> {
    let mut adapters = Vec::new();
    for interface in get_if_addrs().map_err(|e| format!("读取网卡失败: {e}"))? {
        let IfAddr::V4(v4) = interface.addr else { continue };
        if v4.ip.is_loopback() || v4.ip.is_link_local() || v4.ip.is_unspecified() { continue; }
        let (display_name, connected) = adapter_details(&interface.name).unwrap_or((None, true));
        if !connected { continue; }
        let ip = u32::from(v4.ip);
        let mask = u32::from(v4.netmask);
        // Some Windows drivers expose an active physical adapter with a /32
        // mask. That would make its "broadcast" equal to the host address,
        // which cannot be used for LAN discovery. These devices use a
        // 192.168.x.x LAN, so fall back to the corresponding /24 broadcast.
        let broadcast = if v4.netmask == std::net::Ipv4Addr::new(255, 255, 255, 255)
            && v4.ip.octets()[0..2] == [192, 168]
        {
            let [a, b, c, _] = v4.ip.octets();
            std::net::Ipv4Addr::new(a, b, c, 255)
        } else {
            std::net::Ipv4Addr::from(ip | !mask)
        };
        let adapter = NetworkAdapter {
            display_name,
            name: interface.name,
            ip: v4.ip.to_string(),
            netmask: v4.netmask.to_string(),
            broadcast: broadcast.to_string(),
        };
        if !adapters.iter().any(|current: &NetworkAdapter| current.ip == adapter.ip) {
            adapters.push(adapter);
        }
    }
    adapters.sort_by_key(|adapter| {
        let label = adapter.display_name.as_deref().unwrap_or(&adapter.name);
        let normalized = label.to_ascii_lowercase();
        let virtual_adapter = normalized.contains("virtual")
            || normalized.contains("vethernet")
            || normalized.contains("vmware");
        (virtual_adapter, label.to_owned())
    });
    Ok(adapters)
}

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum DiscoveryProtocol {
    #[default]
    Broadcast,
    Multicast,
}

fn send_multicast_discovery(adapter_ip: Ipv4Addr, frame: &[u8]) -> Result<UdpSocket, String> {
    // Replies go to a different multicast group and port than requests.
    let (reply_group, reply_port) = MULTICAST_REPLY;
    let receiver = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, reply_port))
        .map_err(|e| format!("无法监听 UDP 组播响应端口 {reply_port}: {e}"))?;
    receiver.join_multicast_v4(&reply_group, &adapter_ip)
        .map_err(|e| format!("无法加入 UDP 组播组 {reply_group}:{reply_port}: {e}"))?;

    let sender = bind_client_udp(&adapter_ip.to_string())?;
    socket2::SockRef::from(&sender).set_multicast_if_v4(&adapter_ip)
        .map_err(|e| format!("无法设置 UDP 组播发送网卡 {adapter_ip}: {e}"))?;
    sender.set_multicast_ttl_v4(1)
        .map_err(|e| format!("无法设置 UDP 组播 TTL: {e}"))?;
    let (group, port) = MULTICAST_REQUEST;
    sender.send_to(frame, MULTICAST_REQUEST)
        .map_err(|e| format!("发送 UDP 组播到 {group}:{port} 失败: {e}"))?;
    Ok(receiver)
}

fn discover_devices_blocking(timeout_ms: u64, adapter_ip: String, protocol: DiscoveryProtocol) -> Result<Vec<DeviceInfo>, String> {
    let result = (|| -> Result<Vec<DeviceInfo>, String> {
        let adapter = network_adapters()?.into_iter().find(|adapter| adapter.ip == adapter_ip)
            .ok_or_else(|| format!("找不到网卡地址 {adapter_ip}，请刷新网卡列表"))?;
        let request = json!({"version": PROTOCOL_VERSION, "devtype": [-1], "hostip": adapter.ip, "cmd": 101});
        let frame = frame_json(&request)?;
        let socket = match protocol {
            DiscoveryProtocol::Broadcast => {
                let socket = bind_client_udp(&adapter.ip)?;
                socket.set_broadcast(true).map_err(|e| format!("网卡 {} 无法开启 UDP 广播: {e}", adapter.ip))?;
                let directed_target = format!("{}:37020", adapter.broadcast);
                socket.send_to(&frame, &directed_target).map_err(|e| format!("发送子网广播到 {directed_target} 失败: {e}"))?;
                if directed_target != BROADCAST_TARGET {
                    socket.send_to(&frame, BROADCAST_TARGET).map_err(|e| format!("发送全局广播到 {BROADCAST_TARGET} 失败: {e}"))?;
                }
                socket
            }
            DiscoveryProtocol::Multicast => {
                let ip = adapter.ip.parse::<Ipv4Addr>()
                    .map_err(|e| format!("网卡 IPv4 地址无效: {e}"))?;
                send_multicast_discovery(ip, &frame)?
            }
        };
        socket.set_read_timeout(Some(Duration::from_millis(200))).map_err(|e| format!("设置 UDP 读取超时失败: {e}"))?;

        let deadline = Instant::now() + Duration::from_millis(timeout_ms.clamp(500, 10_000));
        let mut devices = Vec::new();
        let mut buffer = [0u8; 65535];
        while Instant::now() < deadline {
            match socket.recv_from(&mut buffer) {
                Ok((size, source)) => {
                    let Ok(value) = parse_discovery_frame(&buffer[..size]) else { continue };
                    // Discovery replies from some firmware omit `errcode`; keep
                    // accepting those, but reject an explicit non-zero code.
                    if value.get("cmd").and_then(Value::as_i64) != Some(101)
                        || (value.get("errcode").is_some() && !errcode_is_ok(&value)) { continue; }
                    let device = discovery_device(&value, &source.ip().to_string());
                    if !devices.iter().any(|current: &DeviceInfo| current.devsn == device.devsn && current.ip == device.ip) { devices.push(device); }
                }
                Err(e) if is_retryable_udp_receive_error(&e) => {}
                Err(e) => return Err(format!("接收搜索响应失败: {e}")),
            }
        }
        Ok(devices)
    })();
    let mode = match protocol {
        DiscoveryProtocol::Broadcast => "广播",
        DiscoveryProtocol::Multicast => "组播",
    };
    result.map_err(|e| format!("通过网卡 {adapter_ip} {mode}搜索设备失败: {e}"))
}

fn upgrade_device_blocking<F>(request: UpgradeRequest, report: F) -> Result<UpgradeResult, String>
where
    F: Fn(&str, u8),
{
    let device_ip = request.device_ip.clone();
    let device_port = request.device_port;
    let devsn = if request.devsn.is_empty() { "未知".to_string() } else { request.devsn.clone() };
    let version = request.version.clone();
    let method = request.method.clone();
    let file_path = request.file_path.clone();
    let result = (|| -> Result<UpgradeResult, String> {
        report("preparing", 0);
        let path = Path::new(&request.file_path);
        let metadata = path.metadata().map_err(|e| format!("无法读取升级文件 {}: {e}", path.display()))?;
        if !metadata.is_file() { return Err(format!("升级路径不是文件: {}", path.display())); }
        let file_name = path.file_name().and_then(|v| v.to_str())
            .ok_or_else(|| format!("无法识别升级包文件名: {}", path.display()))?.to_string();
        let mut md5_file = File::open(path).map_err(|e| format!("无法打开升级文件 {}: {e}", path.display()))?;
        let mut md5_context = md5::Context::new();
        let mut buffer = [0u8; 64 * 1024];
        loop {
            let read = md5_file.read(&mut buffer).map_err(|e| format!("读取升级文件 {} 失败: {e}", path.display()))?;
            if read == 0 { break; }
            md5_context.consume(&buffer[..read]);
        }
        let digest = format!("{:x}", md5_context.compute());
        let host_ip = local_ip_for(&format!("{}:{}", request.device_ip, request.device_port))
            .map_err(|e| format!("无法确定到设备 {} 的本机出口 IP: {e}", request.device_ip))?;
        let socket = bind_client_udp(&host_ip)?;
        socket.set_broadcast(true).map_err(|e| format!("无法开启 UDP 广播: {e}"))?;
        socket.set_read_timeout(Some(Duration::from_millis(400))).map_err(|e| format!("设置 UDP 读取超时失败: {e}"))?;
        // Most V2 devices advertise the multicast command port (37010), which rejects
        // ordinary unicast. Device identity fields keep the directed broadcast targeted.
        let primary_target = format!("{}:37020", request.device_ip);
        let fallback_target = BROADCAST_TARGET.to_string();

        let mut start = base_request(&host_ip, &request, 103);
        start["data"] = json!({"packagesize": metadata.len(), "transfer": 2});
        report("openingReceiver", 3);
        let start_response = send_upgrade_command(&socket, &primary_target, &fallback_target, &start, Duration::from_secs(10))
            .map_err(|e| format!("升级阶段「开启数据接收(cmd 103)」失败: {e}"))?;
        let data = start_response.get("data").ok_or_else(|| format!(
            "设备未返回数据接收地址（cmd 103 完整响应: {}）",
            clip_text(&start_response.to_string(), 300)
        ))?;
        let data_ip = data.get("dataip").and_then(Value::as_str).filter(|v| !v.is_empty()).unwrap_or(&request.device_ip);
        let data_port = data.get("port").and_then(Value::as_u64).and_then(|v| u16::try_from(v).ok()).unwrap_or(CLIENT_PORT);
        let address = format!("{data_ip}:{data_port}");
        let mut stream = TcpStream::connect_timeout(
            &address.parse().map_err(|_| format!("设备返回的 TCP 地址无效: {address}"))?,
            Duration::from_secs(5),
        ).map_err(|e| format!("连接设备文件端口 {address} 失败: {e}"))?;
        stream.set_write_timeout(Some(Duration::from_secs(30))).map_err(|e| format!("设置 TCP 写入超时失败: {e}"))?;
        let mut file = File::open(path).map_err(|e| format!("无法打开升级文件 {}: {e}", path.display()))?;
        let mut sent = 0u64;
        let mut last_percent = 0u8;
        loop {
            let read = file.read(&mut buffer).map_err(|e| format!("读取升级文件 {} 失败: {e}", path.display()))?;
            if read == 0 { break; }
            stream.write_all(&buffer[..read])
                .map_err(|e| format!("发送升级文件失败（目标 {address}，已发送 {sent}/{} 字节）: {e}", metadata.len()))?;
            sent += read as u64;
            let percent = ((sent.saturating_mul(85) / metadata.len().max(1)) + 5).min(90) as u8;
            if percent != last_percent {
                report("transferring", percent);
                last_percent = percent;
            }
        }
        stream.flush().map_err(|e| format!("刷新升级数据失败（目标 {address}）: {e}"))?;
        report("finalizing", 92);
        // Low-performance devices may acknowledge the last TCP write before it is
        // fully persisted. Keep the connection alive while the receiver catches up.
        std::thread::sleep(Duration::from_secs(8));

        let mut finish = base_request(&host_ip, &request, 104);
        finish["data"] = json!({"transfer": 2});
        report("verifying", 95);
        send_upgrade_command(&socket, &primary_target, &fallback_target, &finish, Duration::from_secs(10))
            .map_err(|e| format!("升级阶段「结束数据推送(cmd 104)」失败: {e}"))?;
        // Command 104 tells the device to close its data receiver. Keep TCP open
        // until that acknowledgement so older firmware does not crash while
        // handling a client-initiated disconnect at 100%.
        drop(stream);
        std::thread::sleep(Duration::from_secs(3));
        let mut upgrade = base_request(&host_ip, &request, 105);
        upgrade["data"] = json!({
            "packagename": file_name,
            "packageMD5": digest,
            "packageType": request.package_type.as_deref().unwrap_or("system"),
            "forceUpgrade": request.force_upgrade
        });
        report("startingInstall", 98);
        send_upgrade_command(&socket, &primary_target, &fallback_target, &upgrade, Duration::from_secs(60))
            .map_err(|e| format!("升级阶段「下发升级命令(cmd 105)」失败（包 {file_name}，MD5 {digest}）: {e}"))?;
        report("complete", 100);
        Ok(UpgradeResult { bytes_sent: metadata.len(), md5: digest })
    })();
    result.map_err(|e| format!(
        "设备 {device_ip}:{device_port} 升级失败（SN {devsn}，协议 {version}，方式 {method}，升级包 {file_path}）: {e}"
    ))
}

fn ssh_port(value: &str) -> Result<u16, String> {
    let value = value.trim();
    if value.is_empty() {
        return Ok(22);
    }
    value.parse::<u16>().ok().filter(|port| *port != 0)
        .ok_or_else(|| "SSH port must be between 1 and 65535.".to_string())
}

fn connect_ssh(ip: &str, password: Option<&str>, port: &str) -> Result<Session, String> {
    let port = ssh_port(port)?;
    let password = password.map(str::to_owned).or_else(|| std::env::var("DEVICE_SSH_PASSWORD").ok()).filter(|value| !value.is_empty())
        .ok_or("Please enter the SSH password in the device panel.")?;
    let tcp = TcpStream::connect_timeout(
        &format!("{ip}:{port}").parse().map_err(|_| "设备 SSH 地址无效")?,
        Duration::from_secs(8),
    ).map_err(|e| match e.kind() {
        std::io::ErrorKind::TimedOut => format!("SSH connection timed out ({ip}:{port})"),
        std::io::ErrorKind::ConnectionRefused => format!("SSH connection refused ({ip}:{port}). Check whether SSH is enabled."),
        _ => format!("无法连接 SSH {SSH_USER}@{ip}:{port}: {e}"),
    })?;
    tcp.set_read_timeout(Some(Duration::from_secs(30))).map_err(|e| format!("设置 SSH 读取超时失败 ({ip}): {e}"))?;
    tcp.set_write_timeout(Some(Duration::from_secs(30))).map_err(|e| format!("设置 SSH 写入超时失败 ({ip}): {e}"))?;
    let mut session = Session::new().map_err(|e| format!("创建 SSH 会话失败 ({ip}): {e}"))?;
    session.set_tcp_stream(tcp);
    session.set_timeout(30_000);
    session.handshake().map_err(|e| format!("SSH 握手失败 ({ip}:{port}): {e}"))?;
    session.userauth_password(SSH_USER, &password)
        .map_err(|e| format!("SSH 认证失败 ({SSH_USER}@{ip}，请检查密码): {e}"))?;
    if !session.authenticated() {
        return Err(format!("SSH 身份验证失败 ({SSH_USER}@{ip})"));
    }
    Ok(session)
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn upgrade_device_over_ssh<F>(request: UpgradeRequest, report: F) -> Result<UpgradeResult, String>
where
    F: Fn(&str, u8),
{
    let device_ip = request.device_ip.clone();
    let file_path = request.file_path.clone();
    let result = (|| -> Result<UpgradeResult, String> {
        report("sshConnecting", 3);
        let path = Path::new(&request.file_path);
        let metadata = path.metadata().map_err(|e| format!("无法读取升级文件 {}: {e}", path.display()))?;
        if !metadata.is_file() { return Err(format!("升级路径不是文件: {}", path.display())); }
        let file_name = path.file_name().and_then(|value| value.to_str())
            .ok_or_else(|| format!("无法识别升级包文件名: {}", path.display()))?;
        let remote_path = format!("{SSH_UPGRADE_DIR}/{file_name}");
        let session = connect_ssh(&request.device_ip, request.ssh_password.as_deref(), &request.ssh_port)?;
        let sftp = session.sftp().map_err(|e| format!("启动 SFTP 失败 ({device_ip}): {e}"))?;
        if sftp.stat(Path::new(SSH_UPGRADE_DIR)).is_err() {
            sftp.mkdir(Path::new(SSH_UPGRADE_DIR), 0o755)
                .map_err(|e| format!("创建远端升级目录 {SSH_UPGRADE_DIR} 失败: {e}"))?;
        }

        let mut local_file = File::open(path).map_err(|e| format!("无法打开升级文件 {}: {e}", path.display()))?;
        let mut remote_file = sftp.create(Path::new(&remote_path))
            .map_err(|e| format!("创建远端升级文件 {remote_path} 失败: {e}"))?;
        let mut md5_context = md5::Context::new();
        let mut buffer = [0u8; 64 * 1024];
        let mut sent = 0u64;
        loop {
            let read = local_file.read(&mut buffer).map_err(|e| format!("读取升级文件 {} 失败: {e}", path.display()))?;
            if read == 0 { break; }
            remote_file.write_all(&buffer[..read])
                .map_err(|e| format!("通过 SFTP 上传升级文件失败（目标 {remote_path}，已发送 {sent}/{} 字节）: {e}", metadata.len()))?;
            md5_context.consume(&buffer[..read]);
            sent += read as u64;
            let percent = ((sent.saturating_mul(85) / metadata.len().max(1)) + 5).min(90) as u8;
            report("sshUploading", percent);
        }
        remote_file.flush().map_err(|e| format!("刷新远端升级文件 {remote_path} 失败: {e}"))?;
        drop(remote_file);
        let remote_size = sftp.stat(Path::new(&remote_path))
            .map_err(|e| format!("读取远端升级文件 {remote_path} 信息失败: {e}"))?.size.unwrap_or(0);
        if remote_size != metadata.len() {
            return Err(format!("SFTP 上传不完整（{remote_path}）：本地 {} 字节，远端 {remote_size} 字节", metadata.len()));
        }

        report("startingSshInstall", 98);
        let command = format!(
            "nohup /script/firmwareupgrade {} >/tmp/firmwareupgrade.log 2>&1 </dev/null & echo $!",
            shell_quote(&remote_path)
        );
        let mut channel = session.channel_session().map_err(|e| format!("创建 SSH 命令通道失败: {e}"))?;
        channel.exec(&command).map_err(|e| format!("执行 SSH 升级命令失败（{command}）: {e}"))?;
        let mut output = String::new();
        channel.read_to_string(&mut output).map_err(|e| format!("读取 SSH 命令响应失败: {e}"))?;
        channel.wait_close().map_err(|e| format!("等待 SSH 命令结束失败: {e}"))?;
        let status = channel.exit_status().map_err(|e| format!("读取 SSH 命令状态失败: {e}"))?;
        if status != 0 {
            return Err(format!("SSH 升级命令启动失败，退出码 {status}；命令输出: {}", clip_text(output.trim(), 300)));
        }
        if output.trim().parse::<u32>().is_err() {
            return Err(format!("SSH 升级命令未返回有效进程号：{}（请查看设备 /tmp/firmwareupgrade.log）", clip_text(output.trim(), 300)));
        }
        report("complete", 100);
        Ok(UpgradeResult { bytes_sent: sent, md5: format!("{:x}", md5_context.compute()) })
    })();
    result.map_err(|e| format!("设备 {device_ip} SSH 升级失败（升级包 {file_path}，远端目录 {SSH_UPGRADE_DIR}）: {e}"))
}

fn safe_ftp_name(entry: &str) -> Option<String> {
    let trimmed = entry.trim().trim_end_matches(['/', '\\']);
    let name = trimmed.rsplit(['/', '\\']).next()?.trim();
    if name.is_empty() || name == "." || name == ".." {
        return None;
    }
    Some(name.to_string())
}

fn download_ftp_tree(
    ftp: &mut FtpStream,
    remote_dir: &str,
    local_dir: &Path,
    stats: &mut DownloadStats,
) -> Result<(), String> {
    ftp.cwd(remote_dir).map_err(|e| format!("无法进入 FTP 目录 {remote_dir}: {e}"))?;
    fs::create_dir_all(local_dir).map_err(|e| format!("无法创建目录 {}: {e}", local_dir.display()))?;
    let entries = ftp.nlst(None).map_err(|e| format!("无法读取 FTP 目录 {remote_dir}: {e}"))?;

    for entry in entries {
        let Some(name) = safe_ftp_name(&entry) else { continue };
        if ftp.cwd(&name).is_ok() {
            ftp.cdup().map_err(|e| format!("无法返回 FTP 上级目录: {e}"))?;
            download_ftp_tree(ftp, &name, &local_dir.join(&name), stats)?;
            continue;
        }

        let data = ftp.simple_retr(&name).map_err(|e| format!("下载 FTP 文件 {name} 失败: {e}"))?.into_inner();
        fs::write(local_dir.join(&name), &data).map_err(|e| format!("保存文件 {name} 失败: {e}"))?;
        stats.files += 1;
        stats.bytes += data.len() as u64;
    }

    ftp.cdup().map_err(|e| format!("无法退出 FTP 目录 {remote_dir}: {e}"))?;
    Ok(())
}

fn is_sftp_directory(stat: &FileStat) -> bool {
    stat.perm.map(|perm| perm & 0o170000 == 0o040000).unwrap_or(false)
}

fn download_sftp_tree(
    sftp: &Sftp,
    remote_dir: &Path,
    local_dir: &Path,
    stats: &mut DownloadStats,
) -> Result<(), String> {
    fs::create_dir_all(local_dir).map_err(|e| format!("无法创建目录 {}: {e}", local_dir.display()))?;
    let entries = sftp.readdir(remote_dir).map_err(|e| format!("无法读取 SFTP 目录 {}: {e}", remote_dir.display()))?;
    for (remote_path, stat) in entries {
        let Some(name) = remote_path.file_name().and_then(|value| value.to_str()).and_then(safe_ftp_name) else { continue };
        let local_path = local_dir.join(&name);
        if is_sftp_directory(&stat) {
            download_sftp_tree(sftp, &remote_path, &local_path, stats)?;
            continue;
        }
        let mut remote_file = sftp.open(&remote_path).map_err(|e| format!("打开 SFTP 文件 {} 失败: {e}", remote_path.display()))?;
        let mut local_file = File::create(&local_path).map_err(|e| format!("创建文件 {} 失败: {e}", local_path.display()))?;
        let bytes = std::io::copy(&mut remote_file, &mut local_file).map_err(|e| format!("下载 SFTP 文件 {} 失败: {e}", remote_path.display()))?;
        stats.files += 1;
        stats.bytes += bytes;
    }
    Ok(())
}

fn download_logs_over_ssh(ip: &str, password: Option<&str>, port: &str, root: &Path, stats: &mut DownloadStats) -> Result<(), String> {
    let session = connect_ssh(ip, password, port)?;
    let sftp = session.sftp().map_err(|e| format!("启动 SFTP 失败: {e}"))?;
    download_sftp_tree(&sftp, Path::new("/data/logger"), &root.join("logger"), stats)
}

fn download_device_logs_blocking(request: LogDownloadRequest) -> Result<LogDownloadResult, String> {
    let ip = request.ip.clone();
    let destination_text = request.destination.clone();
    let result = (|| -> Result<LogDownloadResult, String> {
        let destination = Path::new(&request.destination);
        if !destination.is_dir() {
            return Err(format!("请选择有效的日志保存目录（当前路径无效: {}）", destination.display()));
        }

        let device_name = if request.devsn.trim().is_empty() { request.ip.replace('.', "_") } else { request.devsn.trim().to_string() };
        let timestamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
            .map_err(|e| format!("读取系统时间失败: {e}"))?.as_secs();
        let root = destination.join(format!("{device_name}_{timestamp}"));
        let mut stats = DownloadStats::default();
        let ftp_result = (|| -> Result<(), String> {
            let mut ftp = FtpStream::connect((request.ip.as_str(), 10005))
                .map_err(|e| format!("无法连接 FTP {}:10005: {e}", request.ip))?;
            ftp.login("admin", &request.password)
                .map_err(|e| format!("FTP 登录失败，请检查设备密码（admin@{}:10005）: {e}", request.ip))?;
            ftp.transfer_type(FileType::Binary).map_err(|e| format!("设置 FTP 二进制模式失败: {e}"))?;
            download_ftp_tree(&mut ftp, "logger", &root.join("logger"), &mut stats)?;
            if request.include_records {
                download_ftp_tree(&mut ftp, "record", &root.join("record"), &mut stats)?;
            }
            let _ = ftp.quit();
            Ok(())
        })();

        let method = if ftp_result.is_ok() {
            "FTP".to_string()
        } else {
            stats = DownloadStats::default();
            download_logs_over_ssh(&request.ip, request.ssh_password.as_deref(), &request.ssh_port, &root, &mut stats)
                .map_err(|ssh_error| format!("FTP 获取失败: {}; SSH 备用获取也失败: {ssh_error}", ftp_result.unwrap_err()))?;
            "SSH/SFTP".to_string()
        };

        Ok(LogDownloadResult {
            saved_path: root.to_string_lossy().into_owned(),
            files_downloaded: stats.files,
            bytes_downloaded: stats.bytes,
            method,
        })
    })();
    result.map_err(|e| format!("设备 {ip} 日志下载失败（保存目录 {destination_text}）: {e}"))
}

pub fn cli_upgrade_device(
    device_ip: String,
    device_port: u16,
    devsn: String,
    devtype: i64,
    mac: String,
    version: String,
    file_path: String,
    password: String,
) -> Result<String, String> {
    let result = upgrade_device_blocking(UpgradeRequest {
        version,
        device_ip,
        device_port,
        devsn,
        devtype,
        mac,
        file_path,
        password,
        ssh_password: None,
        ssh_port: String::new(),
        package_type: Some("system".into()),
        force_upgrade: false,
        method: "protocol".into(),
    }, |_, _| {})?;
    serde_json::to_string(&result).map_err(|e| e.to_string())
}

pub fn cli_download_logs(
    ip: String,
    devsn: String,
    password: String,
    destination: String,
) -> Result<String, String> {
    let result = download_device_logs_blocking(LogDownloadRequest {
        ip,
        devsn,
        password,
        ssh_password: None,
        ssh_port: String::new(),
        destination,
        include_records: false,
    })?;
    serde_json::to_string(&result).map_err(|e| e.to_string())
}

fn action_label(action: &str) -> &'static str {
    match action {
        "activate" => "激活设备(/setPassWord)",
        "password" => "修改密码(/setPassWord)",
        "reboot" => "重启设备(/restartDevice)",
        "reset" => "重置设备(/device/reset)",
        "network" => "修改网络(/setNetInfo)",
        _ => "设备操作",
    }
}

fn http_device_action_blocking(request: DeviceActionRequest) -> Result<Value, String> {
    let ip = request.ip.clone();
    let action = request.action.clone();
    let label = action_label(&action);
    let base = format!("http://{ip}:8090");
    let (url, fields): (String, Vec<(&str, String)>) = match action.as_str() {
        "activate" => {
            if request.new_password.trim().is_empty() { return Err(format!("{label} 失败: 新密码不能为空（设备 {ip}）")); }
            (format!("{base}/setPassWord"), vec![("oldPass", request.new_password.clone()), ("newPass", request.new_password)])
        }
        "password" => {
            if request.old_password.trim().is_empty() || request.new_password.trim().is_empty() { return Err(format!("{label} 失败: 新旧密码均不能为空（设备 {ip}）")); }
            (format!("{base}/setPassWord"), vec![("oldPass", request.old_password), ("newPass", request.new_password)])
        }
        "reboot" => (format!("{base}/restartDevice"), vec![("pass", request.password)]),
        "reset" => (format!("{base}/device/reset"), vec![("pass", request.password), ("delete", request.reset_all.to_string())]),
        "network" => {
            let mut fields = vec![("pass", request.password), ("isDHCPMod", if request.dhcp { "1" } else { "2" }.to_string())];
            if !request.dhcp {
                if request.new_ip.trim().is_empty() || request.gateway.trim().is_empty() || request.dns.trim().is_empty() {
                    return Err(format!("{label} 失败: 静态 IP、网关和 DNS 不能为空（设备 {ip}）"));
                }
                fields.extend([
                    ("ip", request.new_ip),
                    ("gateway", request.gateway),
                    ("subnetMask", request.netmask),
                    ("DNS", request.dns),
                ]);
            }
            (format!("{base}/setNetInfo"), fields)
        }
        "logs" => return Err(format!("{label} 失败: 当前协议文档未提供日志下载接口，无法安全执行（设备 {ip}）")),
        _ => return Err(format!("不支持的设备操作 {action}（设备 {ip}）")),
    };
    let form: Vec<(&str, &str)> = fields.iter().map(|(key, value)| (*key, value.as_str())).collect();
    let response = match ureq::post(&url).timeout(Duration::from_secs(8)).send_form(&form) {
        Ok(response) => response,
        Err(ureq::Error::Status(code, response)) => {
            let body = response.into_string().unwrap_or_default();
            return Err(format!(
                "{label} 失败: 设备 {ip} 返回 HTTP {code}；响应内容: {}",
                clip_text(body.trim(), 400)
            ));
        }
        Err(error) => return Err(format!("{label} 失败: 请求 {url} 时设备接口调用失败: {error}")),
    };
    let body = response.into_string().map_err(|e| format!("{label} 失败: 读取 {url} 的响应失败: {e}"))?;
    let value: Value = serde_json::from_str(&body).map_err(|e| format!(
        "{label} 失败: 设备响应不是有效 JSON ({e})；原始响应: {}",
        clip_text(body.trim(), 400)
    ))?;
    if value.get("success").and_then(Value::as_bool) == Some(false) || value.get("result").and_then(Value::as_i64) == Some(0) {
        let msg = value.get("msg").and_then(Value::as_str).unwrap_or("设备操作失败");
        return Err(format!("{label} 失败: {msg}；设备响应: {}", clip_text(body.trim(), 400)));
    }
    Ok(value)
}

#[tauri::command]
fn list_network_adapters() -> Result<Vec<NetworkAdapter>, String> {
    network_adapters()
}

#[tauri::command]
async fn discover_devices(
    timeout_ms: Option<u64>,
    adapter_ip: String,
    protocol: Option<DiscoveryProtocol>,
) -> Result<Vec<DeviceInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        discover_devices_blocking(timeout_ms.unwrap_or(3500), adapter_ip, protocol.unwrap_or_default())
    })
        .await.map_err(|e| format!("设备搜索任务执行异常: {e}"))?
}

#[tauri::command]
async fn upgrade_device(app: tauri::AppHandle, request: UpgradeRequest) -> Result<UpgradeResult, String> {
    let identity = if !request.devsn.is_empty() {
        request.devsn.clone()
    } else if !request.mac.is_empty() {
        request.mac.clone()
    } else {
        "device".to_string()
    };
    let device_key = format!("{}-{}", identity, request.device_ip);
    tauri::async_runtime::spawn_blocking(move || {
        let report = |stage: &str, percent: u8| {
            let _ = app.emit("upgrade-progress", UpgradeProgress {
                device_key: device_key.clone(),
                stage: stage.to_string(),
                percent,
            });
        };
        if request.method == "ssh" {
            upgrade_device_over_ssh(request, report)
        } else {
            upgrade_device_blocking(request, report)
        }
    }).await.map_err(|e| format!("升级任务执行异常: {e}"))?
}

#[tauri::command]
async fn device_action(request: DeviceActionRequest) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || http_device_action_blocking(request))
        .await.map_err(|e| format!("设备操作任务执行异常: {e}"))?
}

#[tauri::command]
async fn download_device_logs(
    request: Option<LogDownloadRequest>,
    ip: Option<String>,
    devsn: Option<String>,
    password: Option<String>,
    destination: Option<String>,
    include_records: Option<bool>,
) -> Result<LogDownloadResult, String> {
    let parsed = resolve_log_download_request(request, ip, devsn, password, destination, include_records);
    tauri::async_runtime::spawn_blocking(move || download_device_logs_blocking(parsed))
        .await.map_err(|e| format!("日志下载任务执行异常: {e}"))?
}

fn startup_log(event: &str) {
    use std::io::Write;
    let Some(base) = std::env::var_os("LOCALAPPDATA").or_else(|| std::env::var_os("HOME")) else {
        return;
    };
    let folder = std::path::PathBuf::from(base).join("FirmwareDeviceManager");
    if std::fs::create_dir_all(&folder).is_err() { return; }
    let path = folder.join("startup.log");
    if std::fs::metadata(&path).is_ok_and(|m| m.len() > 256 * 1024) {
        let _ = std::fs::rename(&path, folder.join("startup.previous.log"));
    }
    if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let time = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
        let _ = writeln!(file, "{} pid={} v{} {event}", time.as_secs(), std::process::id(), env!("CARGO_PKG_VERSION"));
    }
}

#[tauri::command]
fn startup_event(event: String) {
    match event.as_str() {
        "frontend_started" | "frontend_ready" | "render_error" | "script_error" |
        "promise_error" | "startup_timeout" => startup_log(&event),
        _ => {}
    }
}

#[tauri::command]
async fn test_ssh(ip: String, password: String, port: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        connect_ssh(&ip, Some(&password), port.as_deref().unwrap_or_default()).map(|_| ())
    }).await.map_err(|_| "SSH test unavailable".to_string())?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    startup_log("starting");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let version = std::process::Command::new("cmd.exe")
            .args(["/d", "/c", "ver"]).creation_flags(0x08000000).output()
            .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_owned())
            .unwrap_or_default();
        let runtime = wry::webview_version().unwrap_or_else(|_| "unavailable".into());
        startup_log(&format!("{version} WebView2={runtime}"));
    }
    tauri::Builder::default()
        .on_page_load(|_, payload| {
            startup_log(&format!("page_{:?}", payload.event()));
        })
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![startup_event, test_ssh, list_network_adapters, discover_devices, upgrade_device, device_action, download_device_logs])
        .run(tauri::generate_context!())
        .unwrap_or_else(|error| {
            startup_log("runtime_error");
            panic!("error while running tauri application: {error}");
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ssh_port_defaults_and_validates() {
        assert_eq!(ssh_port(" ").unwrap(), 22);
        assert_eq!(ssh_port("2222").unwrap(), 2222);
        for invalid in ["0", "65536", "abc", "-1"] {
            assert!(ssh_port(invalid).is_err());
        }
    }

    #[test]
    fn ssh_rejects_empty_password_before_connecting() {
        let error = connect_ssh("invalid", Some(""), "").err().unwrap();
        assert!(error.contains("SSH password"));
    }

    #[test]
    fn protocol_frame_round_trips() {
        let value = json!({"version":"V1.0","cmd":101});
        let frame = frame_json(&value).unwrap();
        assert_eq!(&frame[..8], b"YFZN\0\0\0\0");
        assert_eq!(parse_frame(&frame).unwrap(), value);
    }

    #[test]
    fn discovery_accepts_complete_json_with_incorrect_header_length() {
        let value = json!({"version":"V1.1", "cmd":101, "devtype":"601", "errcode":0});
        let mut frame = frame_json(&value).unwrap();
        assert_eq!(parse_discovery_frame(&frame).unwrap(), value);
        frame[8..12].copy_from_slice(&12u32.to_be_bytes());
        assert_eq!(parse_discovery_frame(&frame).unwrap(), value);
        frame.pop();
        assert!(parse_discovery_frame(&frame).is_err());
    }

    #[test]
    fn discovery_keeps_modern_and_legacy_device_fields() {
        let modern = discovery_device(&json!({
            "version": "V2.0", "devtype": 601, "deviceModel": "K52-2302", "devsn": "SN1",
            "data": {"devinfo": "K52", "cp": "CP123", "passenable": false, "factoryTest": false,
                "networks": [
                    {"ip":"192.168.42.11", "type":"wlan", "isDHCPMode":false, "mac":"AA"},
                    {"ip":"192.168.43.12", "type":"ether", "isDHCPMode":true, "mac":"BB", "ifName":"eth0", "status":0, "dns":["8.8.8.8", ""]}
                ], "issues":{"enable":true}}
        }), "192.168.43.12");
        assert_eq!(modern.ip, "192.168.43.12");
        assert_eq!(modern.mac, "BB");
        assert_eq!(modern.device_model, "K52-2302");
        assert_eq!(modern.cp, "CP123");
        assert_eq!(modern.pass_enabled, Some(false));
        assert_eq!(modern.security_questions, Some(true));
        assert_eq!(modern.networks[1].dhcp, Some(true));
        assert_eq!(modern.networks[1].dns, vec!["8.8.8.8"]);
        assert_eq!(modern.networks[1].status, Some(json!(0)));

        let legacy = discovery_device(&json!({
            "version":"V1.1", "devtype":"601", "devip":"192.168.42.132",
            "data":{"devsn":"SN2", "devinfo":"UfaceX", "isDHCPMode":1, "netmask":"255.255.252.0", "gateway":"192.168.40.1", "mac":"CC"}
        }), "192.168.42.132");
        assert_eq!(legacy.devtype, 601);
        assert_eq!(legacy.devinfo, "UfaceX");
        assert_eq!(legacy.mac, "CC");
        assert_eq!(legacy.networks[0].ip, "192.168.42.132");
        assert_eq!(legacy.networks[0].dhcp, Some(true));
        assert_eq!(legacy.networks[0].gateway, "192.168.40.1");
        assert!(legacy.device_model.is_empty());
        assert_eq!(legacy.pass_enabled, None);
    }

    #[test]
    fn password_matches_protocol_example() {
        assert_eq!(encrypt_password("abcd1234"), "S2FKT0d0a3FzaU5lNWx2bkJJSjY0QT09");
    }

    #[test]
    fn shell_quote_escapes_single_quotes() {
        assert_eq!(shell_quote("/data/a'b.tar.gz"), "'/data/a'\\''b.tar.gz'");
    }

    #[test]
    fn windows_udp_connection_reset_is_retryable() {
        let error = std::io::Error::from_raw_os_error(10054);
        assert!(is_retryable_udp_receive_error(&error));
    }

    #[test]
    fn ftp_names_stay_inside_download_directory() {
        assert_eq!(safe_ftp_name("/logger/app.log").as_deref(), Some("app.log"));
        assert_eq!(safe_ftp_name("record\\image.jpg").as_deref(), Some("image.jpg"));
        assert_eq!(safe_ftp_name(".."), None);
        assert_eq!(safe_ftp_name("/"), None);
    }

    #[test]
    fn log_download_request_accepts_camel_and_snake_case() {
        let camel: LogDownloadRequest = serde_json::from_value(json!({
            "ip": "192.168.1.10", "devsn": "SN1", "password": "pwd",
            "destination": "C:/logs", "includeRecords": true
        })).unwrap();
        assert_eq!(camel.ip, "192.168.1.10");
        assert!(camel.include_records);

        let snake: LogDownloadRequest = serde_json::from_value(json!({
            "ip": "192.168.1.10", "devsn": "SN1", "password": "pwd",
            "destination": "C:/logs", "include_records": true
        })).unwrap();
        assert!(snake.include_records);
    }

    #[test]
    fn command_context_names_the_failing_stage() {
        let request = json!({"cmd": 103, "devip": "192.168.40.247", "devsn": "SN123"});
        let context = command_context(&request);
        assert!(context.contains("开启数据接收(cmd 103)"));
        assert!(context.contains("192.168.40.247"));
        assert!(context.contains("SN123"));
    }

    #[test]
    fn device_error_detail_keeps_code_message_and_response() {
        let response = json!({"cmd": 105, "errcode": -7, "msg": "密码错误", "devsn": "SN1"});
        let detail = response_error_detail(&response);
        assert!(detail.contains("设备返回错误码 -7"));
        assert!(detail.contains("msg=密码错误"));
        assert!(detail.contains("完整响应"));
        assert!(!errcode_is_ok(&response));
    }

    #[test]
    fn errcode_accepts_numeric_and_string_zero() {
        assert!(errcode_is_ok(&json!({"errcode": 0})));
        assert!(errcode_is_ok(&json!({"errcode": "0"})));
        assert!(!errcode_is_ok(&json!({"errcode": 1})));
        assert!(!errcode_is_ok(&json!({})));
    }

    #[test]
    fn clip_text_truncates_long_device_responses() {
        let long = "x".repeat(600);
        let clipped = clip_text(&long, 500);
        assert!(clipped.chars().count() <= 501);
        assert!(clipped.ends_with('…'));
    }

    #[test]
    fn log_download_request_supports_flat_arguments() {
        let request = resolve_log_download_request(
            None,
            Some("192.168.1.10".into()),
            Some("SN1".into()),
            None,
            Some("C:/logs".into()),
            Some(true),
        );
        assert_eq!(request.ip, "192.168.1.10");
        assert_eq!(request.devsn, "SN1");
        assert_eq!(request.password, "");
        assert_eq!(request.destination, "C:/logs");
        assert!(request.include_records);
    }
}
