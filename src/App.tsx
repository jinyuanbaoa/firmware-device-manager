import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import "./App.css";

type OpenPathFn = (path: string, openWith?: string) => Promise<void>;

type ToastOptions = {
  tone?: "info" | "error";
  duration?: number;
  detailKey?: string;
};

type ToastState = { text: string; tone: "info" | "error"; detailKey?: string };

type FailureContextRow = { label: string; value: string };

type FailureDetail = {
  title: string;
  operation: string;
  device: string;
  time: string;
  message: string;
  translated: string;
  hint: string;
  context: FailureContextRow[];
};

// 全局 toast 函数引用
let globalShowToast: ((message: string, options?: ToastOptions) => void) | null = null;

type SearchResult = {
  id: number;
  name: string;
  path: string;
  size: number;
  modification_time: string;
  is_directory: boolean;
};

type FavoriteViewMode = "compact" | "detail";
type Language = "en" | "zh";
type AppTheme = "light" | "eye" | "dark";
type UpgradeMethod = "protocol" | "ssh";

type FavoriteItem = SearchResult & {
  favoriteKey: string;
  alias: string;
  added_at: string;
};

type FavoriteFolder = {
  id: string;
  name: string;
  created_at: string;
  items: FavoriteItem[];
};

type FavoriteStorageState = {
  folders: FavoriteFolder[];
  activeFolderId: string;
};

type ScanStatusValue = "running" | "success" | "failed";

type ScanStatus = {
  heartbeat_at: string | null;
  is_scanning: boolean;
  last_error: string | null;
  last_scan_finished_at: string | null;
  last_scan_id: string | null;
  last_scan_started_at: string | null;
  last_scan_status: ScanStatusValue | null;
  scan_token: string | null;
  scanning_pid: number | null;
  scanning_started_at: string | null;
};

type DiscoveryProtocol = "broadcast" | "multicast";

type SearchResponse = {
  items: SearchResult[];
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
  last_scan_id: string | null;
  last_scan_started_at: string | null;
  last_scan_finished_at: string | null;
  last_scan_status: ScanStatusValue | null;
  is_scanning: boolean;
};

type ScanStartResponse = {
  started: boolean;
  reason?: string;
  scan_id?: string;
  started_at?: string;
  scan_state?: ScanStatus;
};

type LanDeviceNetwork = {
  ip: string;
  mac: string;
  type: string;
  dhcp: boolean | null;
  netmask: string;
  gateway: string;
  dns: string[];
  ifName: string;
  status: unknown;
};

type LanDevice = {
  version: string;
  ip: string;
  mac: string;
  devsn: string;
  devtype: number;
  devinfo: string;
  software: string;
  port: number;
  passEnabled: boolean | null;
  deviceModel: string;
  cp: string;
  factoryTest: boolean | null;
  securityQuestions: boolean | null;
  networks: LanDeviceNetwork[];
};

const DEVICE_COLUMNS = [
  { key: "ip", en: "Device IP", zh: "设备 IP" },
  { key: "devsn", en: "Serial number", zh: "设备序列号" },
  { key: "software", en: "Software version", zh: "软件版本" },
  { key: "type", en: "Device type", zh: "设备类型" },
  { key: "model", en: "Product model", zh: "详细产品型号" },
  { key: "cp", en: "CP number", zh: "CP 号" },
  { key: "password", en: "Password protection", zh: "密码保护" },
  { key: "dhcp", en: "DHCP", zh: "DHCP" },
  { key: "network", en: "Network type", zh: "网络类型" },
  { key: "protocol", en: "Protocol version", zh: "协议版本" },
  { key: "factory", en: "Factory test", zh: "工厂测试模式" },
  { key: "mac", en: "MAC address", zh: "MAC 地址" },
  { key: "interface", en: "Interface name", zh: "网卡名称" },
  { key: "status", en: "Network status code", zh: "网络状态码" },
  { key: "netmask", en: "Subnet mask", zh: "子网掩码" },
  { key: "gateway", en: "Gateway", zh: "网关" },
  { key: "dns", en: "DNS", zh: "DNS" },
  { key: "port", en: "Command port", zh: "指令端口" },
  { key: "security", en: "Security questions", zh: "密保问题" },
] as const;

type DeviceColumn = typeof DEVICE_COLUMNS[number]["key"];
const DEFAULT_DEVICE_COLUMNS: DeviceColumn[] = ["ip", "devsn", "software", "type", "model", "cp", "password", "dhcp", "network"];
const ADVANCED_DEVICE_FIELDS = DEVICE_COLUMNS.filter((column) => !["ip", "devsn", "software", "type"].includes(column.key));
const DEVICE_COLUMNS_STORAGE_KEY = "firmware-device-columns";
const UNKNOWN_DEVICE_FIELD = "__unknown__";

type UpgradeResult = {
  bytes_sent: number;
  md5: string;
};

type UpgradeProgress = {
  deviceKey: string;
  stage: "preparing" | "openingReceiver" | "transferring" | "finalizing" | "verifying" | "startingInstall" | "sshConnecting" | "sshUploading" | "startingSshInstall" | "complete";
  percent: number;
};

type LogDownloadResult = {
  savedPath: string;
  filesDownloaded: number;
  bytesDownloaded: number;
  method: string;
};

type NetworkAdapter = {
  name: string;
  displayName?: string | null;
  ip: string;
  netmask: string;
  broadcast: string;
};

const DEFAULT_API_BASE = "http://192.168.1.184:58084";
const API_BASE_STORAGE_KEY = "firmware-search-api-base";
const FAVORITES_STORAGE_KEY = "firmware-search-favorites";
const FAVORITE_VIEW_MODE_STORAGE_KEY = "firmware-search-favorite-view-mode";
const LANGUAGE_STORAGE_KEY = "firmware-search-language";
const THEME_STORAGE_KEY = "firmware-search-theme";
const DEFAULT_FAVORITE_FOLDER_ID = "default";
const PAGE_SIZE = 100;

type PaginationState = {
  total: number | null;
  limit: number;
  offset: number;
  hasMore: boolean;
  keyword: string;
};

// 常量配置
const CONFIG = {
  UNC_PREFIX: "\\\\192.168.1.8\\终端产品部固件版本管理\\",
  MOUNT_POINT: "/Volumes/终端产品部固件版本管理",
} as const;

function App() {
  const [language, setLanguage] = useState<Language>(() => getStoredLanguage());
  const [theme, setTheme] = useState<AppTheme>(getStoredTheme);
  const [keyword, setKeyword] = useState("");
  const [pathInput, setPathInput] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [pagination, setPagination] = useState<PaginationState>({
    total: null,
    limit: PAGE_SIZE,
    offset: 0,
    hasMore: false,
    keyword: "",
  });
  const [isLoading, setIsLoading] = useState(false);
  const [apiBase, setApiBase] = useState(() => getStoredApiBase());
  const [apiBaseInput, setApiBaseInput] = useState(() => getStoredApiBase());
  const [isConfigOpen, setIsConfigOpen] = useState(false);
  const [isFavoritesOpen, setIsFavoritesOpen] = useState(false);
  const [favoriteFolders, setFavoriteFolders] = useState<FavoriteFolder[]>(() => getStoredFavoriteState().folders);
  const [activeFavoriteFolderId, setActiveFavoriteFolderId] = useState(() => getStoredFavoriteState().activeFolderId);
  const [favoriteViewMode, setFavoriteViewMode] = useState<FavoriteViewMode>(() => getStoredFavoriteViewMode());
  const [newFavoriteFolderName, setNewFavoriteFolderName] = useState("");
  const [editingFavoriteFolderId, setEditingFavoriteFolderId] = useState<string | null>(null);
  const [editingFavoriteFolderName, setEditingFavoriteFolderName] = useState("");
  const [openFavoriteMenuKey, setOpenFavoriteMenuKey] = useState<string | null>(null);
  const [editingFavoriteAliasKey, setEditingFavoriteAliasKey] = useState<string | null>(null);
  const [editingFavoriteAlias, setEditingFavoriteAlias] = useState("");
  const [scanStatus, setScanStatus] = useState<ScanStatus | null>(null);
  const [isScanStarting, setIsScanStarting] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [failureDetails, setFailureDetails] = useState<Record<string, FailureDetail>>({});
  const [activeFailureKey, setActiveFailureKey] = useState<string | null>(null);
  const [deviceDetailsText, setDeviceDetailsText] = useState<string | null>(null);
  const [devices, setDevices] = useState<LanDevice[]>([]);
  const [networkAdapters, setNetworkAdapters] = useState<NetworkAdapter[]>([]);
  const [isRefreshingAdapters, setIsRefreshingAdapters] = useState(false);
  const [selectedAdapterIp, setSelectedAdapterIp] = useState("");
  const [selectedDeviceKey, setSelectedDeviceKey] = useState("");
  const [sshPort, setSshPort] = useState("");
  const [sshPassword, setSshPassword] = useState("");
  const [devicePassword, setDevicePassword] = useState("1");
  const [discoveryProtocol, setDiscoveryProtocol] = useState<DiscoveryProtocol>("broadcast");
  const [isDiscovering, setIsDiscovering] = useState(false);
  const [upgradingPath, setUpgradingPath] = useState<string | null>(null);
  const [deviceFilter, setDeviceFilter] = useState("");
  const [softwareVersionFilter, setSoftwareVersionFilter] = useState("");
  const [deviceTypeFilter, setDeviceTypeFilter] = useState("all");
  const [deviceFieldFilters, setDeviceFieldFilters] = useState<Partial<Record<DeviceColumn, string>>>({});
  const [deviceColumns, setDeviceColumns] = useState<DeviceColumn[]>(getStoredDeviceColumns);
  const [selectedDeviceKeys, setSelectedDeviceKeys] = useState<Set<string>>(new Set());
  const [selectedPackagePath, setSelectedPackagePath] = useState("");
  const [upgradeMethod, setUpgradeMethod] = useState<UpgradeMethod>("ssh");
  const [deviceResults, setDeviceResults] = useState<Record<string, string>>({});
  const [upgradeProgress, setUpgradeProgress] = useState<Record<string, UpgradeProgress>>({});
  const [isDeviceOperating, setIsDeviceOperating] = useState(false);
  const toastTimerRef = useRef<number | null>(null);
  const openPathFnRef = useRef<OpenPathFn | null>(null);
  const tx = (english: string, chinese: string) => language === "en" ? english : chinese;

  function changeLanguage(nextLanguage: Language) {
    setLanguage(nextLanguage);
    writeStoredValue(LANGUAGE_STORAGE_KEY, nextLanguage);
  }

  function changeTheme(nextTheme: AppTheme) {
    setTheme(nextTheme);
    document.documentElement.dataset.theme = nextTheme;
    writeStoredValue(THEME_STORAGE_KEY, nextTheme);
  }

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    // Match native window controls to the app theme when running in Tauri.
    import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) => getCurrentWindow().setTheme(theme === "dark" ? "dark" : "light"))
      .catch(() => {});
  }, [theme]);

  function favoriteFolderName(folder?: FavoriteFolder) {
    if (!folder) return tx("Default", "默认");
    return folder.id === DEFAULT_FAVORITE_FOLDER_ID ? tx("Default", "默认") : folder.name;
  }

  useEffect(() => {
    const isTauri = typeof window !== "undefined" && 
                    ((window as any).__TAURI__ || 
                     (window as any).__TAURI_INTERNALS__ ||
                     navigator.userAgent.includes("Tauri"));

    if (isTauri) {
      import("@tauri-apps/plugin-opener")
        .then((module) => {
          openPathFnRef.current = module.openPath;
        })
        .catch(() => {});
    }
  }, []);

  useEffect(() => {
    refreshNetworkAdapters();
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    listen<UpgradeProgress>("upgrade-progress", ({ payload }) => {
      if (!disposed) {
        setUpgradeProgress((current) => ({ ...current, [payload.deviceKey]: payload }));
      }
    }).then((cleanup) => {
      if (disposed) cleanup(); else unlisten = cleanup;
    }).catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    document.documentElement.lang = language === "en" ? "en" : "zh-CN";
    import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) => getCurrentWindow().setTitle(
        language === "en" ? "Firmware & Device Manager" : "固件与设备管理"
      ))
      .catch(() => {});
  }, [language]);

  const formattedResults = useMemo(() => {
    return results.map((item) => {
      return {
        item,
        isDirectory: item.is_directory,
        formattedPath: formatFilePath(item.path),
        formattedSize: formatFileSize(item.size, language),
      };
    });
  }, [language, results]);

  const activeFavoriteFolder = useMemo(() => {
    return favoriteFolders.find((folder) => folder.id === activeFavoriteFolderId) ?? favoriteFolders[0];
  }, [activeFavoriteFolderId, favoriteFolders]);

  const favorites = activeFavoriteFolder?.items ?? [];
  const totalFavoriteCount = useMemo(() => {
    return favoriteFolders.reduce((total, folder) => total + folder.items.length, 0);
  }, [favoriteFolders]);

  const favoriteKeys = useMemo(() => {
    return new Set(
      favoriteFolders.flatMap((folder) => folder.items.map((item) => item.favoriteKey))
    );
  }, [favoriteFolders]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current != null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  function showToast(message: string, options: ToastOptions = {}) {
    const tone = options.tone ?? "info";
    setToast({ text: message, tone, detailKey: options.detailKey });
    if (toastTimerRef.current != null) {
      window.clearTimeout(toastTimerRef.current);
    }
    // Failures stay on screen longer so the detailed reason can actually be read.
    const duration = options.duration ?? (tone === "error" ? 8000 : 2000);
    toastTimerRef.current = window.setTimeout(() => setToast(null), duration);
  }

  function showFailureToast(message: string, detailKey?: string) {
    showToast(message, { tone: "error", detailKey });
  }

  function clearDeviceFailure(key: string) {
    setFailureDetails((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
  }

  function recordDeviceFailure(key: string, detail: FailureDetail, summaryLabel: string): string {
    setFailureDetails((current) => ({ ...current, [key]: detail }));
    const summary = `${summaryLabel}: ${summarizeError(detail.translated || detail.message)}`;
    setDeviceResults((current) => ({ ...current, [key]: summary }));
    return summary;
  }

  function makeFailureDetail(args: {
    title: string;
    operation: string;
    device: LanDevice;
    error: unknown;
    fallback: string;
    context?: FailureContextRow[];
  }): FailureDetail {
    const raw = extractErrorMessage(args.error) || args.fallback;
    return {
      title: args.title,
      operation: args.operation,
      device: `${args.device.ip}${args.device.devsn ? ` · ${args.device.devsn}` : ""}`,
      time: new Date().toLocaleString(),
      message: raw,
      translated: localizeBackendError(raw, language),
      hint: failureHint(raw, language),
      context: args.context ?? [],
    };
  }

  useEffect(() => {
    globalShowToast = showToast;
    return () => {
      globalShowToast = null;
    };
  }, []);

  useEffect(() => {
    refreshScanStatus({ showError: false });
  }, [apiBase]);

  useEffect(() => {
    if (!scanStatus?.is_scanning) return;

    const interval = window.setInterval(() => {
      refreshScanStatus({ showError: false });
    }, 3000);

    return () => window.clearInterval(interval);
  }, [apiBase, scanStatus?.is_scanning]);

  useEffect(() => {
    if (!openFavoriteMenuKey) return;

    function handleDocumentPointerDown(event: PointerEvent) {
      const target = event.target;
      if (target instanceof Element && target.closest(".favoriteMenuWrap")) return;
      setOpenFavoriteMenuKey(null);
    }

    document.addEventListener("pointerdown", handleDocumentPointerDown);
    return () => document.removeEventListener("pointerdown", handleDocumentPointerDown);
  }, [openFavoriteMenuKey]);

  async function performSearch(nextOffset = 0, keywordOverride?: string) {
    const trimmed = (keywordOverride ?? keyword).trim();
    if (!trimmed) {
      showToast(tx("Enter a version or project name", "请输入版本号或项目名称"));
      return;
    }

    setIsLoading(true);
    try {
      const params = new URLSearchParams({
        keyword: trimmed,
        limit: String(PAGE_SIZE),
        offset: String(nextOffset),
      });
      const url = `${apiBase}/files?${params.toString()}`;
      const res = await fetch(url, { method: "GET" });
      if (!res.ok) {
        showFailureToast(await httpErrorDetail(res, tx("Search failed", "搜索失败"), language));
        return;
      }
      const data = (await res.json()) as SearchResponse;
      setResults(data.items);
      setPagination(toPaginationState(data, trimmed));
      updateScanStatusFromSearch(data);
      showToast(tx(`${data.items.length} results on this page`, `当前页 ${data.items.length} 条结果`));
    } catch (error) {
      showFailureToast(toErrorMessage(error, tx("Search failed", "搜索失败"), language));
    } finally {
      setIsLoading(false);
    }
  }

  function handleSearchSubmit() {
    performSearch(0);
  }

  function goToPreviousPage() {
    if (isLoading || pagination.offset <= 0) return;
    const pageSize = getPositiveNumber(pagination.limit, PAGE_SIZE);
    performSearch(Math.max(0, pagination.offset - pageSize), pagination.keyword);
  }

  function goToNextPage() {
    if (isLoading || !pagination.hasMore) return;
    const pageSize = getPositiveNumber(pagination.limit, PAGE_SIZE);
    performSearch(pagination.offset + pageSize, pagination.keyword);
  }

  function updateScanStatusFromSearch(data: SearchResponse) {
    const nextScanStatus = toScanStatusFromSearch(data);

    setScanStatus((current) => ({
      ...nextScanStatus,
      heartbeat_at: current?.heartbeat_at ?? nextScanStatus.heartbeat_at,
      last_error: current?.last_error ?? nextScanStatus.last_error,
      scan_token: current?.scan_token ?? nextScanStatus.scan_token,
      scanning_pid: current?.scanning_pid ?? nextScanStatus.scanning_pid,
    }));
  }

  async function refreshScanStatus(options: { showError?: boolean } = {}) {
    try {
      const res = await fetch(`${apiBase}/scan/status`, { method: "GET" });
      if (!res.ok) {
        if (options.showError) showFailureToast(await httpErrorDetail(res, tx("Failed to get scan status", "获取扫描状态失败"), language));
        return;
      }
      const data = (await res.json()) as ScanStatus;
      setScanStatus(data);
    } catch (error) {
      if (options.showError) showFailureToast(toErrorMessage(error, tx("Failed to get scan status", "获取扫描状态失败"), language));
    }
  }

  async function handleStartScan() {
    setIsScanStarting(true);
    try {
      const res = await fetch(`${apiBase}/scan`, { method: "POST" });
      const bodyText = await res.text();
      let data: Partial<ScanStartResponse> = {};
      try {
        data = bodyText ? (JSON.parse(bodyText) as ScanStartResponse) : {};
      } catch {
        // Keep the raw body so the failure reason is not lost when the server
        // replies with HTML or plain text instead of JSON.
      }
      if (data.scan_state) {
        setScanStatus(data.scan_state);
      }

      if (res.status === 202 && data.started) {
        showToast(tx("Rescan started", "已开始重新扫描"));
        return;
      }

      if (res.status === 409 || data.reason === "scan_already_running") {
        showToast(tx("A scan is already running", "扫描正在进行中"));
        return;
      }

      const reason = data.reason ? ` · ${data.reason}` : "";
      const body = bodyText.trim() ? ` · ${bodyText.trim().slice(0, 300)}` : "";
      showFailureToast(`${tx("Failed to start scan", "启动扫描失败")}: HTTP ${res.status} ${res.statusText}${reason}${body}`);
    } catch (error) {
      showFailureToast(toErrorMessage(error, tx("Failed to start scan", "启动扫描失败"), language));
    } finally {
      setIsScanStarting(false);
    }
  }

  function handleSaveApiBase() {
    const normalized = normalizeApiBase(apiBaseInput);
    if (!normalized) {
      showToast(tx("Enter a valid server address", "请输入有效的服务器地址"));
      return;
    }

    setApiBase(normalized);
    setApiBaseInput(normalized);
    writeStoredValue(API_BASE_STORAGE_KEY, normalized);
    setResults([]);
    setScanStatus(null);
    setIsConfigOpen(false);
    showToast(tx("Server address updated", "服务器地址已更新"));
  }

  function toggleFavoriteInFolder(item: SearchResult, folderId: string) {
    const favoriteKey = makeFavoriteKey(item);
    const folder = favoriteFolders.find((current) => current.id === folderId);
    if (!folder) return;

    const isFavorite = folder.items.some((favorite) => favorite.favoriteKey === favoriteKey);

    setFavoriteFolders((current) => {
      const next = current.map((currentFolder) => {
        if (currentFolder.id !== folderId) return currentFolder;

        return {
          ...currentFolder,
          items: isFavorite
            ? currentFolder.items.filter((favorite) => favorite.favoriteKey !== favoriteKey)
            : [{ ...item, favoriteKey, alias: "", added_at: new Date().toISOString() }, ...currentFolder.items],
        };
      });
      saveFavoriteState(next, activeFavoriteFolderId);
      return next;
    });

    const displayName = favoriteFolderName(folder);
    showToast(isFavorite
      ? tx(`Removed from ${displayName}`, `已从${displayName}移除`)
      : tx(`Saved to ${displayName}`, `已收藏到${displayName}`));
  }

  function handleFavoriteAction(item: SearchResult) {
    const favoriteKey = makeFavoriteKey(item);

    if (favoriteFolders.length <= 1) {
      toggleFavoriteInFolder(item, DEFAULT_FAVORITE_FOLDER_ID);
      setOpenFavoriteMenuKey(null);
      return;
    }

    setOpenFavoriteMenuKey((current) => (current === favoriteKey ? null : favoriteKey));
  }

  function removeFavorite(favoriteKey: string) {
    setFavoriteFolders((current) => {
      const next = current.map((folder) => (
        folder.id === activeFavoriteFolderId
          ? { ...folder, items: folder.items.filter((favorite) => favorite.favoriteKey !== favoriteKey) }
          : folder
      ));
      saveFavoriteState(next, activeFavoriteFolderId);
      return next;
    });
    showToast(tx("Removed from favorites", "已取消收藏"));
  }

  function startEditFavoriteAlias(favorite: FavoriteItem) {
    setEditingFavoriteAliasKey(favorite.favoriteKey);
    setEditingFavoriteAlias(favorite.alias);
  }

  function saveFavoriteAlias(favoriteKey: string) {
    setFavoriteFolders((current) => {
      const next = current.map((folder) => (
        folder.id === activeFavoriteFolderId
          ? {
              ...folder,
              items: folder.items.map((favorite) => (
                favorite.favoriteKey === favoriteKey ? { ...favorite, alias: editingFavoriteAlias.trim() } : favorite
              )),
            }
          : folder
      ));
      saveFavoriteState(next, activeFavoriteFolderId);
      return next;
    });
    setEditingFavoriteAliasKey(null);
    setEditingFavoriteAlias("");
    showToast(tx("Alias updated", "别名已更新"));
  }

  function changeActiveFavoriteFolder(folderId: string) {
    setActiveFavoriteFolderId(folderId);
    saveFavoriteState(favoriteFolders, folderId);
    setEditingFavoriteFolderId(null);
  }

  function addFavoriteFolder() {
    const name = newFavoriteFolderName.trim();
    if (!name) {
      showToast(tx("Enter a collection name", "请输入收藏夹名称"));
      return;
    }

    const folder: FavoriteFolder = {
      id: `folder-${Date.now()}`,
      name,
      created_at: new Date().toISOString(),
      items: [],
    };
    const next = [...favoriteFolders, folder];
    setFavoriteFolders(next);
    setActiveFavoriteFolderId(folder.id);
    setNewFavoriteFolderName("");
    saveFavoriteState(next, folder.id);
    showToast(tx("Collection added", "收藏夹已新增"));
  }

  function startEditFavoriteFolder(folder: FavoriteFolder) {
    setEditingFavoriteFolderId(folder.id);
    setEditingFavoriteFolderName(folder.name);
  }

  function saveFavoriteFolderName(folderId: string) {
    const name = editingFavoriteFolderName.trim();
    if (!name) {
      showToast(tx("Enter a collection name", "请输入收藏夹名称"));
      return;
    }

    const next = favoriteFolders.map((folder) => (
      folder.id === folderId ? { ...folder, name } : folder
    ));
    setFavoriteFolders(next);
    setEditingFavoriteFolderId(null);
    setEditingFavoriteFolderName("");
    saveFavoriteState(next, activeFavoriteFolderId);
    showToast(tx("Collection updated", "收藏夹已更新"));
  }

  function deleteFavoriteFolder(folderId: string) {
    if (folderId === DEFAULT_FAVORITE_FOLDER_ID) return;

    const next = favoriteFolders.filter((folder) => folder.id !== folderId);
    const nextActiveId = activeFavoriteFolderId === folderId ? DEFAULT_FAVORITE_FOLDER_ID : activeFavoriteFolderId;
    setFavoriteFolders(next);
    setActiveFavoriteFolderId(nextActiveId);
    setEditingFavoriteFolderId(null);
    saveFavoriteState(next, nextActiveId);
    showToast(tx("Collection deleted", "收藏夹已删除"));
  }

  function changeFavoriteViewMode(nextMode: FavoriteViewMode) {
    setFavoriteViewMode(nextMode);
    writeStoredValue(FAVORITE_VIEW_MODE_STORAGE_KEY, nextMode);
  }

  async function openPath(path: string, isDirectory?: boolean) {
    const platform = detectPlatform();
    
    try {
      const isFile = isDirectory !== undefined ? !isDirectory : checkIsFile(path);
      let targetPath = path;

      if (platform === "windows") {
        if (isFile) {
          targetPath = getParentDir(path, "\\");
        }
        await openPathInWindows(targetPath);
      } else if (platform === "macos") {
        // 如果是 UNC 路径，先转换为本地路径
        if (path.startsWith("\\\\")) {
          const localPath = await convertUncToLocalPath(path);
          if (!localPath) {
            showFailureToast(tx(`Cannot map this UNC path on macOS: ${path}`, `macOS 下无法映射该 UNC 路径: ${path}`));
            return;
          }
          targetPath = localPath;
        } else if (!path.startsWith("/Volumes/")) {
          // 其他格式，直接使用
          targetPath = path;
        }

        if (isFile) {
          targetPath = getParentDir(targetPath, "/");
        }
        await openPathInMac(targetPath);
      }
    } catch (error) {
      showFailureToast(toErrorMessage(error, tx("Unable to open the path", "打开路径失败"), language));
    }
  }

  async function openPathInWindows(path: string) {
    try {
      const { Command } = await import("@tauri-apps/plugin-shell");
      const command = Command.create("explorer", [path]);
      await command.execute();
    } catch {
      if (openPathFnRef.current) {
        await openPathFnRef.current(path);
      } else {
        const module = await import("@tauri-apps/plugin-opener");
        openPathFnRef.current = module.openPath;
        await openPathFnRef.current(path);
      }
    }
  }

  async function openPathInMac(path: string) {
    const { Command } = await import("@tauri-apps/plugin-shell");
    const command = Command.create("open", [path]);
    await command.execute();
  }

  async function openDeviceWebPage(ip: string) {
    try {
      const { openUrl } = await import("@tauri-apps/plugin-opener");
      await openUrl(`http://${ip}:8090`);
    } catch (error) {
      showFailureToast(toErrorMessage(error, tx("Failed to open device web page", "打开设备网页失败"), language));
    }
  }

  async function handleOpenPathInput() {
    const trimmed = pathInput.trim();
    if (!trimmed) {
      showToast(tx("Enter a path", "请输入路径"));
      return;
    }
    await openPath(trimmed);
  }

  async function openInExplorer(itemPath: string, isDirectory: boolean) {
    const fullPath = formatFilePath(itemPath);
    const platform = detectPlatform();
    
    if (platform === "macos") {
      const localPath = await convertUncToLocalPath(fullPath);
      if (!localPath) return;
      await openPath(localPath, isDirectory);
    } else {
      await openPath(fullPath, isDirectory);
    }
  }

  async function handleDiscoverDevices() {
    if (isDiscovering || isRefreshingAdapters) return;
    if (!selectedAdapterIp) {
      showToast(tx("Select a network adapter first", "请先选择用于搜索设备的网卡"));
      return;
    }
    setIsDiscovering(true);
    try {
      const found = await invoke<LanDevice[]>("discover_devices", { timeoutMs: 3500, adapterIp: selectedAdapterIp, protocol: discoveryProtocol });
      setDevices(found);
      setDeviceTypeFilter((current) => found.some((device) => deviceTypeName(device) === current) ? current : "all");
      const foundKeys = new Set(found.map(makeDeviceKey));
      setSelectedDeviceKeys((current) => new Set([...current].filter((key) => foundKeys.has(key))));
      if (found.length === 0) {
        setSelectedDeviceKey("");
        showToast(tx("No LAN devices found", "未发现局域网设备"));
        return;
      }
      const currentStillExists = found.some((device) => makeDeviceKey(device) === selectedDeviceKey);
      if (!currentStillExists) setSelectedDeviceKey(makeDeviceKey(found[0]));
      showToast(tx(`Found ${found.length} device(s)`, `发现 ${found.length} 台设备`));
    } catch (error) {
      showFailureToast(toErrorMessage(error, tx("Device discovery failed", "搜索设备失败"), language));
    } finally {
      setIsDiscovering(false);
    }
  }

  async function refreshNetworkAdapters(notify = false) {
    setIsRefreshingAdapters(true);
    try {
      const adapters = await invoke<NetworkAdapter[]>("list_network_adapters");
      setNetworkAdapters(adapters);
      setSelectedAdapterIp((current) => {
        if (adapters.some((adapter) => adapter.ip === current)) return current;
        return adapters.find((adapter) => adapter.ip.startsWith("192.168."))?.ip ?? adapters[0]?.ip ?? "";
      });
      if (notify) showToast(adapters.length ? tx("Network adapters refreshed", "网卡列表已刷新") : tx("No adapter available", "未找到可用网卡"));
    } catch (error) {
      showFailureToast(toErrorMessage(error, tx("Failed to read network adapters", "读取网卡失败"), language));
    } finally {
      setIsRefreshingAdapters(false);
    }
  }

  const deviceTypeOptions = [...new Set(devices.map(deviceTypeName))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const displayedDeviceColumns = DEVICE_COLUMNS.filter((column) => deviceColumns.includes(column.key));
  const activeAdvancedFilters = Object.entries(deviceFieldFilters).filter(([, value]) => value);
  function updateDeviceColumns(columns: DeviceColumn[]) {
    setDeviceColumns(columns);
    writeStoredValue(DEVICE_COLUMNS_STORAGE_KEY, JSON.stringify(columns));
  }
  const visibleDevices = devices.filter((device) => {
    const query = deviceFilter.trim().toLowerCase();
    const versionQuery = softwareVersionFilter.trim().toLowerCase();
    const matchesQuery = !query || [device.ip, device.devsn, device.deviceModel, device.cp, device.mac, ...device.networks.flatMap((network) => [network.ip, network.mac])]
      .some((value) => value.toLowerCase().includes(query));
    const matchesVersion = !versionQuery || device.software.toLowerCase().includes(versionQuery);
    const matchesAdvancedFilters = activeAdvancedFilters.every(([key, value]) => (deviceFieldValue(device, key as DeviceColumn) || UNKNOWN_DEVICE_FIELD) === value);
    return matchesQuery && matchesVersion && matchesAdvancedFilters && (deviceTypeFilter === "all" || deviceTypeName(device) === deviceTypeFilter);
  });

  const selectedAdapter = networkAdapters.find((adapter) => adapter.ip === selectedAdapterIp);
  const visibleSelectedCount = visibleDevices.filter((device) => selectedDeviceKeys.has(makeDeviceKey(device))).length;
  const allVisibleSelected = visibleDevices.length > 0 && visibleSelectedCount === visibleDevices.length;
  const allDevicesSelected = devices.length > 0 && selectedDeviceKeys.size === devices.length;
  const hiddenSelectedCount = selectedDeviceKeys.size - visibleSelectedCount;

  function setDeviceSelectionFor(targets: LanDevice[], checked: boolean) {
    setSelectedDeviceKeys((current) => {
      const next = new Set(current);
      for (const device of targets) {
        const key = makeDeviceKey(device);
        if (checked) next.add(key);
        else next.delete(key);
      }
      return next;
    });
  }

  function progressText(progress?: UpgradeProgress) {
    if (!progress) return "";
    const labels: Record<UpgradeProgress["stage"], string> = {
      preparing: tx("Preparing", "准备升级"),
      openingReceiver: tx("Opening receiver", "开启接收"),
      transferring: tx("Transferring", "传输固件"),
      finalizing: tx("Finalizing", "等待设备落盘"),
      verifying: tx("Verifying", "校验固件"),
      startingInstall: tx("Starting install", "开始安装"),
      sshConnecting: tx("Connecting with SSH", "连接 SSH"),
      sshUploading: tx("Uploading with SFTP", "SFTP 上传固件"),
      startingSshInstall: tx("Starting SSH install", "启动 SSH 升级"),
      complete: tx("Upgrade accepted", "设备已接受升级"),
    };
    return `${labels[progress.stage]} · ${progress.percent}%`;
  }

  function toggleDeviceSelection(device: LanDevice, checked: boolean) {
    const key = makeDeviceKey(device);
    setSelectedDeviceKeys((current) => {
      const next = new Set(current);
      if (checked) next.add(key); else next.delete(key);
      return next;
    });
    if (checked) setSelectedDeviceKey(key);
  }

  async function selectUpgradePackage() {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({ multiple: false, directory: false, title: tx("Select upgrade package", "选择升级包") });
      if (typeof selected === "string") setSelectedPackagePath(selected);
    } catch (error) {
      showFailureToast(toErrorMessage(error, tx("Failed to select upgrade package", "选择升级包失败"), language));
    }
  }

  function selectedDevices(): LanDevice[] {
    return devices.filter((device) => selectedDeviceKeys.has(makeDeviceKey(device)));
  }

  async function testSsh() {
    const targets = selectedDevices();
    if (targets.length !== 1) {
      showToast(tx("Select one device to test", "请选择一台设备进行测试"));
      return;
    }
    if (!sshPassword) {
      showToast(tx("Enter the SSH password", "请输入 SSH 密码"));
      return;
    }
    const { ip } = targets[0];
    setIsDeviceOperating(true);
    try {
      await invoke("test_ssh", { ip, password: sshPassword, port: sshPort });
      showToast(tx(`SSH login successful: ${ip}`, `SSH 登录成功：${ip}`));
    } catch (error) {
      showToast(String(error), { tone: "error" });
    } finally {
      setIsDeviceOperating(false);
    }
  }

  async function runDeviceAction(action: "activate" | "password" | "reboot" | "reset" | "network" | "logs", targets = selectedDevices()) {
    if (targets.length === 0) { showToast(tx("Select at least one device", "请先选择要操作的设备")); return; }
    let password = "", oldPassword = "", newPassword = "", resetAll = false, dhcp = false;
    let newIp = "", netmask = "", gateway = "", dns = "";
    if (action === "activate") {
      newPassword = window.prompt(tx("Set the device password", "请设置设备密码"))?.trim() ?? "";
      if (!newPassword) return;
    } else if (action === "password") {
      oldPassword = window.prompt(tx("Enter the current password", "请输入旧密码"))?.trim() ?? "";
      if (!oldPassword) return;
      newPassword = window.prompt(tx("Enter the new password", "请输入新密码"))?.trim() ?? "";
      if (!newPassword) return;
    } else {
      password = window.prompt(tx("Enter the device password. Leave blank if none.", "请输入设备密码；设备无密码时直接确定"), devicePassword)?.trim() ?? "";
      if (action === "reset") {
        if (!window.confirm(tx("Resetting will delete device data. Continue?", "重置会删除设备数据，确定继续吗？"))) return;
        resetAll = window.confirm(tx("Restore all device settings as well?", "是否同时恢复全部设备配置？"));
      }
      if (action === "network") {
        if (targets.length !== 1) { showToast(tx("Select one device when changing its IP", "修改 IP 时只能选择一台设备")); return; }
        dhcp = window.confirm(tx("Use DHCP? Select Cancel to configure a static IP.", "是否改为 DHCP 自动获取 IP？选择取消将设置静态 IP。"));
        if (!dhcp) {
          newIp = window.prompt(tx("New IP address", "新 IP 地址"), targets[0].ip)?.trim() ?? "";
          netmask = window.prompt(tx("Subnet mask", "子网掩码"), "255.255.255.0")?.trim() ?? "";
          gateway = window.prompt(tx("Gateway", "网关"))?.trim() ?? "";
          dns = window.prompt("DNS", "114.114.114.114")?.trim() ?? "";
          if (!newIp || !gateway || !dns) return;
        }
      }
      if (action === "reboot" && !window.confirm(tx(`Reboot ${targets.length} device(s)?`, `确定重启 ${targets.length} 台设备吗？`))) return;
    }
    let logDestination = "";
    let includeRecords = false;
    if (action === "logs") {
      try {
        const { open } = await import("@tauri-apps/plugin-dialog");
        const selected = await open({ directory: true, multiple: false, title: tx("Select log destination", "选择日志保存目录") });
        if (typeof selected !== "string") return;
        logDestination = selected;
      } catch (error) {
        showFailureToast(toErrorMessage(error, tx("Failed to select log destination", "选择日志保存目录失败"), language));
        return;
      }
      includeRecords = window.confirm(tx("Also download field images from the record folder?\nSelect Cancel to download logger logs only.", "是否同时下载 record 目录中的现场图片？\n选择“取消”将只下载 logger 日志。"));
    }
    setIsDeviceOperating(true);
    const failures: { key: string; summary: string }[] = [];
    for (const device of targets) {
      const key = makeDeviceKey(device);
      clearDeviceFailure(key);
      setDeviceResults((current) => ({ ...current, [key]: tx("Processing...", "处理中...") }));
      try {
        if (action === "logs") {
          const result = await invoke<LogDownloadResult>("download_device_logs", { request: {
            ip: device.ip, devsn: device.devsn, password, sshPassword, sshPort, destination: logDestination, includeRecords,
          }});
          setDeviceResults((current) => ({ ...current, [key]: tx(`${result.method}: downloaded ${result.filesDownloaded} file(s) · ${result.savedPath}`, `${result.method} 已下载 ${result.filesDownloaded} 个文件 · ${result.savedPath}`) }));
        } else {
          await invoke("device_action", { request: { ip: device.ip, action, password, oldPassword, newPassword, resetAll, dhcp, newIp, netmask, gateway, dns } });
          clearDeviceFailure(key);
          setDeviceResults((current) => ({ ...current, [key]: tx("Completed", "操作成功") }));
        }
      } catch (error) {
        const detail = makeFailureDetail({
          title: tx("Operation failed", "操作失败"),
          operation: deviceActionLabel(action, language),
          device,
          error,
          fallback: tx("Operation failed", "操作失败"),
          context: [
            { label: tx("Action", "操作"), value: deviceActionLabel(action, language) },
            ...(action === "network"
              ? [{ label: tx("Network settings", "网络设置"), value: dhcp ? "DHCP" : `${newIp} / ${netmask || "-"} / ${gateway || "-"} / ${dns || "-"}` }]
              : []),
            ...(action === "logs" ? [{ label: tx("Destination", "保存目录"), value: logDestination }] : []),
          ],
        });
        const summary = recordDeviceFailure(key, detail, tx("Failed", "失败"));
        failures.push({ key, summary });
      }
    }
    setIsDeviceOperating(false);
    if (failures.length > 0) {
      const first = failures[0];
      showFailureToast(
        tx(`${failures.length} device operation(s) failed · ${first.summary}`, `${failures.length} 台设备操作失败 · ${first.summary}`),
        first.key
      );
    }
  }

  async function upgradeSelectedDevices() {
    const targets = selectedDevices();
    if (targets.length === 0) { showToast(tx("Select at least one device to upgrade", "请先选择要升级的设备")); return; }
    if (!selectedPackagePath) { showToast(tx("Select an upgrade package first", "请先选择升级包")); return; }
    const password = upgradeMethod === "protocol"
      ? window.prompt(tx("Enter the device password. Leave blank if none.", "请输入设备密码；设备无密码时直接确定"), devicePassword)?.trim() ?? ""
      : "";
    if (!window.confirm(tx(`Send the upgrade package to ${targets.length} device(s)?`, `确定将升级包下发到 ${targets.length} 台设备吗？`))) return;
    setIsDeviceOperating(true);
    setUpgradingPath(selectedPackagePath);
    const failures: { key: string; summary: string }[] = [];
    for (const device of targets) {
      const key = makeDeviceKey(device);
      setUpgradeProgress((current) => ({ ...current, [key]: { deviceKey: key, stage: "preparing", percent: 0 } }));
      clearDeviceFailure(key);
      setDeviceResults((current) => ({ ...current, [key]: "" }));
      try {
        await invoke<UpgradeResult>("upgrade_device", { request: {
          version: device.version, device_ip: device.ip, device_port: device.port, devsn: device.devsn,
          devtype: device.devtype, mac: device.mac, file_path: selectedPackagePath, password,
          package_type: "system", force_upgrade: false,
          method: upgradeMethod,
          ssh_password: sshPassword,
          ssh_port: sshPort,
        }});
        setDeviceResults((current) => ({ ...current, [key]: "" }));
      } catch (error) {
        const detail = makeFailureDetail({
          title: tx("Upgrade failed", "升级失败"),
          operation: tx("Upgrade device", "设备升级"),
          device,
          error,
          fallback: tx("Upgrade failed", "升级失败"),
          context: [
            { label: tx("Method", "升级方式"), value: upgradeMethod === "ssh" ? "SSH/SFTP" : tx("Protocol", "协议升级") },
            { label: tx("Package", "升级包"), value: selectedPackagePath },
            { label: tx("Protocol version", "协议版本"), value: device.version || "-" },
          ],
        });
        const summary = recordDeviceFailure(key, detail, tx("Upgrade failed", "升级失败"));
        failures.push({ key, summary });
        setUpgradeProgress((current) => {
          const next = { ...current };
          delete next[key];
          return next;
        });
      }
    }
    setUpgradingPath(null);
    setIsDeviceOperating(false);
    if (failures.length > 0) {
      const first = failures[0];
      showFailureToast(
        tx(`${failures.length} upgrade(s) failed · ${first.summary}`, `${failures.length} 台设备升级失败 · ${first.summary}`),
        first.key
      );
    }
  }

  function showDeviceDetails(device: LanDevice) {
    const lines = DEVICE_COLUMNS.map((column) => `${tx(column.en, column.zh)}: ${formatDeviceField(column.key, deviceFieldValue(device, column.key), language)}`);
    lines.push(`${tx("Device type code", "设备类型编码")}: ${device.devtype}`, `${tx("Management port", "管理端口")}: 8090`);
    for (const [index, network] of device.networks.entries()) {
      const value = (text: string) => text || tx("Unknown", "未知");
      lines.push("", tx(`Network interface ${index + 1}`, `网卡 ${index + 1}`),
        `IP: ${value(network.ip)}`, `MAC: ${value(network.mac)}`,
        `${tx("Network type", "网络类型")}: ${formatDeviceField("network", network.type, language)}`,
        `${tx("Interface name", "网卡名称")}: ${value(network.ifName)}`,
        `${tx("Network status code", "网络状态码")}: ${value(networkStatusValue(network.status))}`,
        `DHCP: ${formatDeviceField("dhcp", deviceFlagValue(network.dhcp), language)}`,
        `${tx("Subnet mask", "子网掩码")}: ${value(network.netmask)}`,
        `${tx("Gateway", "网关")}: ${value(network.gateway)}`, `DNS: ${value(network.dns.join(", "))}`);
    }
    setDeviceDetailsText(lines.join("\n"));
  }

  async function handleUpgrade(item: SearchResult) {
    if (item.is_directory) return;
    const device = devices.find((current) => makeDeviceKey(current) === selectedDeviceKey);
    if (!device) {
      showToast(tx("Discover and select a device first", "请先搜索并选择设备"));
      return;
    }
    if (upgradeMethod === "protocol" && device.passEnabled && !devicePassword) {
      showToast(tx("This device requires a password", "该设备需要密码"));
      return;
    }
    const filePath = formatFilePath(item.path);
    if (!window.confirm(tx(`Upgrade ${device.devinfo || device.ip} with ${item.name}?`, `确定将 ${item.name} 升级到 ${device.devinfo || device.ip} 吗？`))) return;

    setUpgradingPath(item.path);
    try {
      const result = await invoke<UpgradeResult>("upgrade_device", {
        request: {
          version: device.version,
          device_ip: device.ip,
          device_port: device.port,
          devsn: device.devsn,
          devtype: device.devtype,
          mac: device.mac,
          file_path: filePath,
          password: devicePassword,
          package_type: "system",
          force_upgrade: false,
          method: upgradeMethod,
          ssh_password: sshPassword,
          ssh_port: sshPort,
        },
      });
      showToast(tx(`Upgrade command sent · ${formatFileSize(result.bytes_sent, language)}`, `升级命令已发送，共 ${formatFileSize(result.bytes_sent, language)}`));
    } catch (error) {
      const key = makeDeviceKey(device);
      const detail = makeFailureDetail({
        title: tx("Upgrade failed", "升级失败"),
        operation: tx("Upgrade device", "设备升级"),
        device,
        error,
        fallback: tx("Upgrade failed", "升级失败"),
        context: [
          { label: tx("Method", "升级方式"), value: upgradeMethod === "ssh" ? "SSH/SFTP" : tx("Protocol", "协议升级") },
          { label: tx("Package", "升级包"), value: filePath },
          { label: tx("Protocol version", "协议版本"), value: device.version || "-" },
        ],
      });
      const summary = recordDeviceFailure(key, detail, tx("Upgrade failed", "升级失败"));
      setUpgradeProgress((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
      showFailureToast(summary, key);
    } finally {
      setUpgradingPath(null);
    }
  }

  const hasApiBaseChanged = normalizeApiBase(apiBaseInput) !== apiBase;
  const isScanning = scanStatus?.is_scanning ?? false;

  return (
    <div className="app">
      <header className="header">
        <div className="headerMain">
          <div className="headerIdentity">
            <div className="languageSwitch" role="group" aria-label={tx("Language", "语言")}>
              <button className={language === "en" ? "active" : ""} type="button" onClick={() => changeLanguage("en")}>EN</button>
              <button className={language === "zh" ? "active" : ""} type="button" onClick={() => changeLanguage("zh")}>中文</button>
            </div>
            <h1 className="title">{tx("Firmware & Device Manager", "固件与设备管理")}</h1>
          </div>
          <div className="headerActions">
            <select className="input themeSelect" aria-label={tx("Theme", "主题")} title={tx("Switch appearance", "切换显示模式")} value={theme} onChange={(event) => changeTheme(event.currentTarget.value as AppTheme)}>
              <option value="light">{tx("Light", "浅色模式")}</option>
              <option value="eye">{tx("Eye comfort", "护眼模式")}</option>
              <option value="dark">{tx("Dark", "暗黑模式")}</option>
            </select>
            <button
              className="btn btnSecondary btnCompact favoriteHeaderButton"
              type="button"
              onClick={() => setIsFavoritesOpen(true)}
              aria-haspopup="dialog"
              aria-expanded={isFavoritesOpen}
            >
              <span className="favoriteHeaderStar">★</span>
              {tx("Favorites", "收藏")}
              {totalFavoriteCount > 0 && <span className="favoriteHeaderCount">{totalFavoriteCount}</span>}
            </button>
            <button
              className="btn btnSecondary btnCompact"
              type="button"
              onClick={() => setIsConfigOpen(true)}
              aria-haspopup="dialog"
              aria-expanded={isConfigOpen}
            >
              {tx("Settings", "配置")}
            </button>
            <div className="compactScan">
              <span className={`statusDot ${getScanStatusTone(scanStatus)}`} />
              <span className="compactScanText">
                {isScanning ? tx("Scanning", "扫描中") : formatCompactScanTime(scanStatus?.last_scan_finished_at, language)}
              </span>
              <button
                className="btn btnSecondary btnCompact"
                type="button"
                onClick={handleStartScan}
                disabled={isScanning || isScanStarting}
              >
                {isScanStarting ? tx("Starting", "启动中") : tx("Rescan", "重新扫描")}
              </button>
            </div>
          </div>
        </div>
      </header>

      <main className="main">
        {scanStatus?.last_error && (
          <div className="scanError">{tx("Latest scan error", "最近扫描错误")}: {scanStatus.last_error}</div>
        )}

        <section className="section">
          <label className="label">{tx("Search files", "搜索文件")}</label>
          <div className="inputGroup">
            <input
              className="input"
              value={keyword}
              placeholder={tx("Enter a version or project name", "请输入版本号或项目名称")}
              onChange={(e) => setKeyword(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleSearchSubmit();
              }}
            />
            {keyword.trim().length > 0 && (
              <button
                className="clearBtn"
                type="button"
                onClick={() => {
                  setKeyword("");
                  setResults([]);
                  setPagination({
                    total: null,
                    limit: PAGE_SIZE,
                    offset: 0,
                    hasMore: false,
                    keyword: "",
                  });
                }}
                aria-label={tx("Clear", "清空")}
                disabled={isLoading}
              >
                ✕
              </button>
            )}
            <button className="btn btnPrimary" type="button" onClick={handleSearchSubmit} disabled={isLoading}>
              {tx("Search", "搜索")}
            </button>
          </div>
        </section>

        <section className="section">
          <label className="label">{tx("Open path", "打开路径")}</label>
          <div className="inputGroup">
            <input
              className="input"
              value={pathInput}
              placeholder={tx("Enter a path, e.g. \\\\192.168.1.8\\...", "请输入路径，例如：\\\\192.168.1.8\\终端产品部固件版本管理\\...")}
              onChange={(e) => setPathInput(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleOpenPathInput();
              }}
            />
            <button className="btn btnPrimary" type="button" onClick={handleOpenPathInput}>
              {tx("Open", "打开")}
            </button>
          </div>
        </section>

        <section className="section deviceConsole">
          <div className="deviceConsoleTitle">{tx("LAN Device Management", "局域网设备管理")}</div>
          <div className="deviceFilterBar">
            <div className="networkAdapterField">
              <label htmlFor="networkAdapter">{tx("Network adapter", "本机网卡")}</label>
              <div className="networkAdapterControls">
                <select id="networkAdapter" className="input" value={selectedAdapterIp} disabled={isRefreshingAdapters || isDiscovering} onChange={(e) => setSelectedAdapterIp(e.currentTarget.value)}>
                  {networkAdapters.length === 0 && <option value="">{tx("No adapter available", "未找到可用网卡")}</option>}
                  {networkAdapters.map((adapter) => <option value={adapter.ip} key={adapter.ip}>{adapter.displayName ? `${adapter.displayName} · ${adapter.ip}` : adapter.ip}</option>)}
                </select>
                <button className="btn btnSecondary btnCompact" type="button" title={tx("Refresh network adapters", "刷新网卡列表")} disabled={isRefreshingAdapters || isDiscovering} onClick={() => refreshNetworkAdapters(true)}>{isRefreshingAdapters ? tx("Refreshing…", "刷新中…") : tx("Refresh", "刷新网卡")}</button>
              </div>
            </div>
            <label>{tx("Filter", "筛选")}<input className="input" value={deviceFilter} placeholder={tx("Serial, IP, MAC, model or CP", "序列号、IP、MAC、型号或 CP")} onChange={(e) => setDeviceFilter(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === "Enter") handleDiscoverDevices(); }} /></label>
            <label>{tx("Software version", "软件版本")}<input className="input" value={softwareVersionFilter} placeholder={tx("Filter by version", "按版本筛选")} onChange={(e) => setSoftwareVersionFilter(e.currentTarget.value)} /></label>
            <label>{tx("Product type", "产品类型")}<select className="input" value={deviceTypeFilter} onChange={(e) => setDeviceTypeFilter(e.currentTarget.value)}>
              <option value="all">{tx("All", "全部")}</option>
              {deviceTypeOptions.map((type) => <option value={type} key={type}>{type}</option>)}
            </select></label>
            <label>{tx("Discovery protocol", "搜索协议")}<select
              className="input"
              value={discoveryProtocol}
              disabled={isDiscovering}
              onChange={(e) => setDiscoveryProtocol(e.currentTarget.value === "multicast" ? "multicast" : "broadcast")}
            >
              <option value="broadcast">{tx("Broadcast", "广播")}</option>
              <option value="multicast">{tx("Multicast", "组播")}</option>
            </select></label>
            <button className="btn btnPrimary" type="button" onClick={handleDiscoverDevices} disabled={isDiscovering || isRefreshingAdapters || !selectedAdapterIp}>{isDiscovering ? tx("Searching...", "搜索中...") : tx("Search", "搜索")}</button>
          </div>
          {selectedAdapter && <details className="adapterDetails">
            <summary>{tx("Adapter details", "网卡详情")}</summary>
            <dl>
              <dt>{tx("Interface ID", "网卡标识")}</dt><dd>{selectedAdapter.name}</dd>
              <dt>{tx("Subnet mask", "子网掩码")}</dt><dd>{selectedAdapter.netmask}</dd>
              <dt>{tx("Broadcast address", "广播地址")}</dt><dd>{selectedAdapter.broadcast}</dd>
            </dl>
          </details>}
          <details className="deviceAdvancedFilters">
            <summary>{tx("Advanced filters", "高级筛选")}{activeAdvancedFilters.length > 0 && ` (${activeAdvancedFilters.length})`}</summary>
            <div className="deviceAdvancedFilterGrid">
              {ADVANCED_DEVICE_FIELDS.map((column) => {
                const current = deviceFieldFilters[column.key] || "";
                const values = [...new Set(devices.map((device) => deviceFieldValue(device, column.key) || UNKNOWN_DEVICE_FIELD))];
                if (current && !values.includes(current)) values.push(current);
                values.sort((a, b) => formatDeviceField(column.key, a, language).localeCompare(formatDeviceField(column.key, b, language), undefined, { numeric: true }));
                return <label key={column.key}>{tx(column.en, column.zh)}<select className="input" value={current} onChange={(event) => { const value = event.currentTarget.value; setDeviceFieldFilters((previous) => ({ ...previous, [column.key]: value })); }}>
                  <option value="">{tx("All", "全部")}</option>
                  {values.map((value) => <option value={value} key={value}>{formatDeviceField(column.key, value, language)}</option>)}
                </select></label>;
              })}
              <button type="button" className="btn btnSecondary btnCompact" onClick={() => { setDeviceFieldFilters({}); setDeviceFilter(""); setSoftwareVersionFilter(""); setDeviceTypeFilter("all"); }}>{tx("Clear all filters", "清除全部筛选")}</button>
            </div>
          </details>
          <div className="deviceCommandBar">
            <button className="btn btnSecondary btnCompact" onClick={() => runDeviceAction("activate")} disabled={isDeviceOperating}>{tx("Activate", "激活")}</button>
            <button className="btn btnSecondary btnCompact" onClick={() => runDeviceAction("password")} disabled={isDeviceOperating}>{tx("Change password", "修改密码")}</button>
            <button className="btn btnSecondary btnCompact" onClick={() => runDeviceAction("reboot")} disabled={isDeviceOperating}>{tx("Reboot", "重启")}</button>
            <button className="btn btnSecondary btnCompact dangerAction" onClick={() => runDeviceAction("reset")} disabled={isDeviceOperating}>{tx("Reset", "重置")}</button>
            <button className="btn btnSecondary btnCompact" onClick={() => runDeviceAction("logs")} disabled={isDeviceOperating}>{tx("Download logs", "日志下载")}</button>
            <div className="packagePicker"><select className="input upgradeMethodSelect" value={upgradeMethod} onChange={(e) => setUpgradeMethod(e.currentTarget.value as UpgradeMethod)} aria-label={tx("Upgrade method", "升级方式")}><option value="protocol">{tx("Protocol", "协议升级")}</option><option value="ssh">SSH</option></select><span title={selectedPackagePath}>{selectedPackagePath || tx("Select upgrade package", "选择升级包")}</span><button className="btn btnSecondary btnCompact" onClick={selectUpgradePackage}>{tx("Browse", "浏览")}</button><button className="btn btnPrimary btnCompact" onClick={upgradeSelectedDevices} disabled={isDeviceOperating || !selectedPackagePath}>{tx("Upgrade", "升级")}</button></div>
          </div>
          <div className="deviceTableToolbar">
            <div className="deviceTableCount" aria-live="polite">
              {tx(`Total ${devices.length} · Showing ${visibleDevices.length} · Selected ${selectedDeviceKeys.size}`,
                `共 ${devices.length} 台 · 显示 ${visibleDevices.length} 台 · 已选 ${selectedDeviceKeys.size} 台`)}
              {hiddenSelectedCount > 0 && <span className="hiddenSelection">
                {tx(` (${hiddenSelectedCount} hidden by filters)`, `（其中 ${hiddenSelectedCount} 台被筛选隐藏）`)}
              </span>}
            </div>
            <div className="deviceSelectionActions">
              <details className="deviceColumnPicker">
                <summary className="btn btnSecondary btnCompact">{tx("Columns", "显示列")} ({displayedDeviceColumns.length})</summary>
                <div className="deviceColumnMenu">
                  <div className="deviceColumnMenuActions">
                    <button type="button" className="btn btnSecondary btnCompact" onClick={() => updateDeviceColumns(DEVICE_COLUMNS.map((column) => column.key))}>{tx("Show all", "显示全部")}</button>
                    <button type="button" className="btn btnSecondary btnCompact" onClick={() => updateDeviceColumns(DEFAULT_DEVICE_COLUMNS)}>{tx("Restore defaults", "恢复默认")}</button>
                  </div>
                  <div className="deviceColumnChecks">
                    {DEVICE_COLUMNS.map((column) => <label key={column.key}><input type="checkbox" checked={deviceColumns.includes(column.key)} onChange={(event) => updateDeviceColumns(event.currentTarget.checked ? [...deviceColumns, column.key] : deviceColumns.filter((key) => key !== column.key))} />{tx(column.en, column.zh)}</label>)}
                  </div>
                </div>
              </details>
              <button type="button" className="btn btnSecondary btnCompact" onClick={() => setDeviceSelectionFor(visibleDevices, !allVisibleSelected)} disabled={visibleDevices.length === 0}>
                {allVisibleSelected ? tx("Deselect filtered results", "取消选择筛选结果") : tx("Select filtered results", "全选筛选结果")}
              </button>
              <button type="button" className="btn btnSecondary btnCompact" onClick={() => setDeviceSelectionFor(devices, !allDevicesSelected)} disabled={devices.length === 0}>
                {allDevicesSelected ? tx("Deselect all devices", "取消选择全部设备") : tx("Select all devices", "全选全部设备")}
              </button>
            </div>
          </div>
          <div className="deviceTableWrap">
            <table className="deviceTable">
              <thead><tr><th><input
                type="checkbox"
                aria-label={tx("Select filtered results", "全选筛选结果")}
                checked={allVisibleSelected}
                disabled={visibleDevices.length === 0}
                ref={(node) => { if (node) node.indeterminate = visibleSelectedCount > 0 && !allVisibleSelected; }}
                onChange={(e) => setDeviceSelectionFor(visibleDevices, e.currentTarget.checked)} /></th><th>#</th>{displayedDeviceColumns.map((column) => <th key={column.key}>{tx(column.en, column.zh)}</th>)}<th>{tx("Actions", "操作")}</th><th>{tx("Result", "操作结果")}</th></tr></thead>
              <tbody>{visibleDevices.map((device, index) => {
                const key = makeDeviceKey(device);
                const failure = failureDetails[key];
                const resultText = deviceResults[key] || progressText(upgradeProgress[key]);
                return <tr key={key} className={selectedDeviceKeys.has(key) ? "selected" : ""}>
                  <td><input type="checkbox" checked={selectedDeviceKeys.has(key)} onChange={(e) => toggleDeviceSelection(device, e.currentTarget.checked)} /></td>
                  <td>{index + 1}</td>
                  {displayedDeviceColumns.map((column) => {
                    const value = formatDeviceField(column.key, deviceFieldValue(device, column.key), language);
                    return <td key={column.key} title={value}>{column.key === "ip" ? <button className="deviceIpLink" type="button" title={tx("Open device web page", "打开设备网页")} aria-label={tx(`Open web page for ${device.ip}`, `打开设备 ${device.ip} 的网页`)} onClick={() => openDeviceWebPage(device.ip)}>{device.ip}</button> : value}</td>;
                  })}
                  <td><div className="tableActions"><button onClick={() => runDeviceAction("network", [device])}>{tx("Change IP", "修改IP")}</button><button onClick={() => runDeviceAction("logs", [device])}>{tx("Logs", "日志下载")}</button><button onClick={() => showDeviceDetails(device)}>{tx("Details", "详情")}</button></div></td>
                  <td
                    className={failure ? "resultError resultFailureCell" : "resultStatus"}
                    title={failure ? `${deviceResults[key] || ""}\n\n${failure.message}` : (resultText || undefined)}
                  >
                    {failure ? (
                      <div className="resultFailure">
                        <span className="resultFailureText">{deviceResults[key]}</span>
                        <button className="resultDetailLink" type="button" onClick={() => setActiveFailureKey(key)}>
                          {tx("Details", "详情")}
                        </button>
                      </div>
                    ) : resultText}
                    {upgradeProgress[key] && upgradeProgress[key].stage !== "complete" && <div className="upgradeProgressTrack"><span style={{ width: `${upgradeProgress[key].percent}%` }} /></div>}
                  </td>
                </tr>;
              })}</tbody>
            </table>
            {visibleDevices.length === 0 && <div className="deviceTableEmpty">{devices.length ? tx("No devices match the current filters", "没有符合当前筛选条件的设备") : tx("Select an adapter, then search for LAN devices", "选择网卡后搜索局域网设备")}</div>}
          </div>
          <div className="deviceConsoleFooter">
            <input className="input sshPort" inputMode="numeric" value={sshPort}
              placeholder={tx("SSH port (22)", "SSH 端口（22）")} aria-label={tx("SSH port", "SSH 端口")}
              onChange={(e) => setSshPort(e.currentTarget.value)} />
            <input className="input" type="password" value={sshPassword} placeholder={tx("SSH password (root)", "SSH 密码（root）")} aria-label="SSH password" onChange={(e) => setSshPassword(e.currentTarget.value)} />
            <button className="btn btnSecondary btnCompact" disabled={isDeviceOperating} onClick={testSsh}>
              {tx("Test SSH connection", "测试 SSH 连接")}
            </button>
            <input className="input" type="password" value={devicePassword} placeholder={tx("Device password (optional)", "常用设备密码（可选）")} onChange={(e) => setDevicePassword(e.currentTarget.value)} /></div>
        </section>

        {formattedResults.length > 0 && (
          <section className="section">
            <div className="results">
              {formattedResults.map(({ item, isDirectory, formattedPath, formattedSize }) => {
                const isFavorite = favoriteKeys.has(makeFavoriteKey(item));
                const favoriteMenuKey = makeFavoriteKey(item);

                return (
                  <div className="resultItem" key={`${item.path}-${item.name}-${item.modification_time}`}>
                    <div className={`resultIcon ${isDirectory ? "folder" : "file"}`}>
                      {isDirectory ? "📁" : "📄"}
                    </div>
                    <div className="resultContent">
                      <div className="resultName">{item.name}</div>
                      <div className="resultPath">{formattedPath}</div>
                      <div className="resultMeta">
                        <span>{tx("Modified", "修改时间")}: {item.modification_time || tx("Unknown", "未知")}</span>
                        {!isDirectory && <span>{tx("Size", "大小")}: {formattedSize}</span>}
                      </div>
                    </div>
                    <div className="resultActions">
                      {!isDirectory && (
                        <button className="btn btnPrimary btnCompact" type="button" onClick={() => handleUpgrade(item)} disabled={upgradingPath != null || devices.length === 0}>
                          {upgradingPath === item.path ? tx("Upgrading...", "升级中...") : tx("Upgrade", "升级")}
                        </button>
                      )}
                      <div className="favoriteMenuWrap">
                        <button
                          className={`actionIconButton favoriteStarButton ${isFavorite ? "active" : ""}`}
                          type="button"
                          onClick={() => handleFavoriteAction(item)}
                          aria-label={isFavorite ? tx("Manage favorite", "管理收藏") : tx("Add to favorites", "收藏")}
                          title={isFavorite ? tx("Manage favorite", "管理收藏") : tx("Add to favorites", "收藏")}
                        >
                          ★
                        </button>
                        {favoriteFolders.length > 1 && openFavoriteMenuKey === favoriteMenuKey && (
                          <div className="favoriteFolderMenu">
                            {favoriteFolders.map((folder) => {
                              const isInFolder = folder.items.some((favorite) => favorite.favoriteKey === favoriteMenuKey);

                              return (
                                <button
                                  className={isInFolder ? "active" : ""}
                                  type="button"
                                  key={folder.id}
                                  onClick={() => {
                                    toggleFavoriteInFolder(item, folder.id);
                                    setOpenFavoriteMenuKey(null);
                                  }}
                                >
                                  <span>{isInFolder ? "★" : "☆"}</span>
                                  <span>{favoriteFolderName(folder)}</span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                      <CopyButton uncPath={formattedPath} language={language} />
                      <DesktopOpenButton
                        onOpen={() => openInExplorer(item.path, isDirectory)}
                        disabled={isLoading}
                        language={language}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="paginationFooter">
              <span className="resultsCount">{formatPaginationSummary(pagination, formattedResults.length, language)}</span>
              <div className="paginationControls">
                <button
                  className="btn btnSecondary btnCompact"
                  type="button"
                  onClick={goToPreviousPage}
                  disabled={isLoading || pagination.offset <= 0}
                >
                  {tx("Previous", "上一页")}
                </button>
                <span className="pageIndicator">{tx(`Page ${getPageNumber(pagination)}`, `第 ${getPageNumber(pagination)} 页`)}</span>
                <button
                  className="btn btnSecondary btnCompact"
                  type="button"
                  onClick={goToNextPage}
                  disabled={isLoading || !pagination.hasMore}
                >
                  {tx("Next", "下一页")}
                </button>
              </div>
            </div>
          </section>
        )}

        {formattedResults.length === 0 && keyword && !isLoading && (
          <div className="empty">{tx("No results", "暂无结果")}</div>
        )}
      </main>

      {isLoading && (
        <div className="overlay">
          <div className="loading">
            <div className="spinner" />
            <span>{tx("Loading...", "加载中...")}</span>
          </div>
        </div>
      )}

      {isFavoritesOpen && (
        <div
          className="modalOverlay"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setIsFavoritesOpen(false);
            }
          }}
        >
          <section className="favoritesDialog" role="dialog" aria-modal="true" aria-labelledby="favorites-title">
            <div className="configHeader">
              <div>
                <h2 className="configTitle" id="favorites-title">{tx("Favorites", "收藏夹")}</h2>
              </div>
              <button
                className="configCloseBtn"
                type="button"
                onClick={() => setIsFavoritesOpen(false)}
                aria-label={tx("Close favorites", "关闭收藏夹")}
              >
                x
              </button>
            </div>
            <div className="favoritesPanel">
              <div className="favoritesLayout">
                <aside className="favoriteFolders">
                  <div className="favoriteFolderCreate">
                    <input
                      className="favoriteFolderInput"
                      value={newFavoriteFolderName}
                      placeholder={tx("New collection", "新收藏夹")}
                      onChange={(e) => setNewFavoriteFolderName(e.currentTarget.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") addFavoriteFolder();
                      }}
                    />
                    <button className="actionIconButton" type="button" onClick={addFavoriteFolder} aria-label={tx("Add collection", "新增收藏夹")} title={tx("Add collection", "新增收藏夹")}>
                      +
                    </button>
                  </div>
                  <div className="favoriteFolderList">
                    {favoriteFolders.map((folder) => {
                      const isEditing = editingFavoriteFolderId === folder.id;
                      const isDefault = folder.id === DEFAULT_FAVORITE_FOLDER_ID;

                      return (
                        <div className={`favoriteFolderItem ${folder.id === activeFavoriteFolderId ? "active" : ""}`} key={folder.id}>
                          {isEditing ? (
                            <input
                              className="favoriteFolderEditInput"
                              value={editingFavoriteFolderName}
                              onChange={(e) => setEditingFavoriteFolderName(e.currentTarget.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") saveFavoriteFolderName(folder.id);
                                if (e.key === "Escape") setEditingFavoriteFolderId(null);
                              }}
                              autoFocus
                            />
                          ) : (
                            <button className="favoriteFolderSelect" type="button" onClick={() => changeActiveFavoriteFolder(folder.id)}>
                              <span>{favoriteFolderName(folder)}</span>
                              <span>{folder.items.length}</span>
                            </button>
                          )}
                          <div className="favoriteFolderActions">
                            {!isDefault && (
                              isEditing ? (
                                <button className="actionIconButton subtle" type="button" onClick={() => saveFavoriteFolderName(folder.id)} aria-label={tx("Save collection", "保存收藏夹")} title={tx("Save", "保存")}>
                                  ✓
                                </button>
                              ) : (
                                <button className="actionIconButton subtle" type="button" onClick={() => startEditFavoriteFolder(folder)} aria-label={tx("Edit collection", "编辑收藏夹")} title={tx("Edit", "编辑")}>
                                  ✎
                                </button>
                              )
                            )}
                            {!isDefault && (
                              <button className="actionIconButton subtle danger" type="button" onClick={() => deleteFavoriteFolder(folder.id)} aria-label={tx("Delete collection", "删除收藏夹")} title={tx("Delete", "删除")}>
                                ×
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </aside>

                <div className="favoriteFolderContent">
                  <div className="favoritesToolbar">
                    <span className="favoritesCount">{favoriteFolderName(activeFavoriteFolder)} · {tx(`${favorites.length} item(s)`, `${favorites.length} 项`)}</span>
                    <div className="segmentedControl" aria-label={tx("Favorites view", "收藏列表显示模式")}>
                      <button
                        className={favoriteViewMode === "compact" ? "active" : ""}
                        type="button"
                        onClick={() => changeFavoriteViewMode("compact")}
                      >
                        {tx("Compact", "简洁")}
                      </button>
                      <button
                        className={favoriteViewMode === "detail" ? "active" : ""}
                        type="button"
                        onClick={() => changeFavoriteViewMode("detail")}
                      >
                        {tx("Details", "详细")}
                      </button>
                    </div>
                  </div>

                  {favorites.length === 0 ? (
                    <div className="favoritesEmpty">{tx("No favorites", "暂无收藏")}</div>
                  ) : (
                    <div className={`favoritesList ${favoriteViewMode}`}>
                      {favorites.map((favorite) => {
                        const isDirectory = favorite.is_directory;
                        const formattedPath = formatFilePath(favorite.path);
                        const formattedSize = formatFileSize(favorite.size, language);
                        const displayName = favorite.alias || favorite.name;
                        const isEditingAlias = editingFavoriteAliasKey === favorite.favoriteKey;

                        return (
                          <div className="favoriteItem" key={favorite.favoriteKey}>
                            <div className={`resultIcon ${isDirectory ? "folder" : "file"}`}>
                              {isDirectory ? "📁" : "📄"}
                            </div>
                            <div className="favoriteContent">
                              <div className="favoriteNameRow">
                                {isEditingAlias ? (
                                  <input
                                    className="favoriteAliasInput"
                                    value={editingFavoriteAlias}
                                    placeholder={tx("Favorite alias", "收藏别名")}
                                    onChange={(e) => setEditingFavoriteAlias(e.currentTarget.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter") saveFavoriteAlias(favorite.favoriteKey);
                                      if (e.key === "Escape") setEditingFavoriteAliasKey(null);
                                    }}
                                    autoFocus
                                  />
                                ) : (
                                  <>
                                    <span className="favoriteName">{displayName}</span>
                                    {favorite.alias && <span className="favoriteOriginalName">{favorite.name}</span>}
                                  </>
                                )}
                              </div>
                              <div className="favoriteDetail">
                                <div className="resultPath">{formattedPath}</div>
                                <div className="resultMeta">
                                  <span>{tx("Modified", "修改时间")}: {favorite.modification_time || tx("Unknown", "未知")}</span>
                                  {!isDirectory && <span>{tx("Size", "大小")}: {formattedSize}</span>}
                                </div>
                              </div>
                            </div>
                            <div className="resultActions favoriteActions">
                              {!isDirectory && (
                                <button className="btn btnPrimary btnCompact" type="button" onClick={() => handleUpgrade(favorite)} disabled={upgradingPath != null || devices.length === 0}>
                                  {upgradingPath === favorite.path ? tx("Upgrading...", "升级中...") : tx("Upgrade", "升级")}
                                </button>
                              )}
                              {isEditingAlias ? (
                                <button
                                  className="actionIconButton"
                                  type="button"
                                  onClick={() => saveFavoriteAlias(favorite.favoriteKey)}
                                  aria-label={tx("Save alias", "保存别名")}
                                  title={tx("Save alias", "保存别名")}
                                >
                                  ✓
                                </button>
                              ) : (
                                <button
                                  className="actionIconButton"
                                  type="button"
                                  onClick={() => startEditFavoriteAlias(favorite)}
                                  aria-label={tx("Edit alias", "编辑别名")}
                                  title={tx("Edit alias", "编辑别名")}
                                >
                                  ✎
                                </button>
                              )}
                              <button
                                className="actionIconButton favoriteStarButton active"
                                type="button"
                                onClick={() => removeFavorite(favorite.favoriteKey)}
                                aria-label={tx("Remove favorite", "取消收藏")}
                                title={tx("Remove favorite", "取消收藏")}
                              >
                                ★
                              </button>
                              <CopyButton uncPath={formattedPath} language={language} />
                              <DesktopOpenButton
                                onOpen={() => openInExplorer(favorite.path, isDirectory)}
                                disabled={isLoading}
                                language={language}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </section>
        </div>
      )}

      {isConfigOpen && (
        <div
          className="modalOverlay"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setApiBaseInput(apiBase);
              setIsConfigOpen(false);
            }
          }}
        >
          <section className="configDialog" role="dialog" aria-modal="true" aria-labelledby="config-title">
            <div className="configHeader">
              <div>
                <h2 className="configTitle" id="config-title">{tx("Settings", "配置")}</h2>
              </div>
              <button
                className="configCloseBtn"
                type="button"
                onClick={() => {
                  setApiBaseInput(apiBase);
                  setIsConfigOpen(false);
                }}
                aria-label={tx("Close settings", "关闭配置")}
              >
                x
              </button>
            </div>
            <div className="configBody">
              <nav className="configNav" aria-label={tx("Settings categories", "配置分类")}>
                <button className="configNavItem active" type="button">{tx("Server", "服务器")}</button>
              </nav>
              <div className="configPanel">
                <div className="configSectionTitle">{tx("Server settings", "服务器设置")}</div>
                <label className="label">{tx("Server address", "服务器地址")}</label>
                <div className="configInputRow">
                  <input
                    className="input monoInput"
                    value={apiBaseInput}
                    placeholder={DEFAULT_API_BASE}
                    onChange={(e) => setApiBaseInput(e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleSaveApiBase();
                    }}
                  />
                </div>
                <div className="configFooter">
                  <button
                    className="btn btnPrimary"
                    type="button"
                    onClick={handleSaveApiBase}
                    disabled={!hasApiBaseChanged}
                  >
                    {tx("Save", "保存")}
                  </button>
                  <button
                    className="btn btnSecondary"
                    type="button"
                    onClick={() => {
                      setApiBaseInput(apiBase);
                      setIsConfigOpen(false);
                    }}
                  >
                    {tx("Cancel", "取消")}
                  </button>
                </div>
              </div>
            </div>
          </section>
        </div>
      )}

      {deviceDetailsText && <div className="modalOverlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setDeviceDetailsText(null); }}>
        <section className="errorDialog" role="dialog" aria-modal="true" aria-labelledby="device-details-title" onKeyDown={(event) => { if (event.key === "Escape") setDeviceDetailsText(null); }}>
          <div className="configHeader">
            <h2 className="configTitle" id="device-details-title">{tx("Device details", "设备详情")}</h2>
            <button className="configCloseBtn" type="button" autoFocus onClick={() => setDeviceDetailsText(null)} aria-label={tx("Close details", "关闭详情")}>x</button>
          </div>
          <div className="errorDialogBody"><pre className="deviceDetailsText">{deviceDetailsText}</pre></div>
          <div className="errorDialogFooter">
            <button className="btn btnSecondary" type="button" onClick={async () => { await copyText(deviceDetailsText); showToast(tx("Device details copied", "设备详情已复制")); }}>{tx("Copy details", "复制详情")}</button>
            <button className="btn btnPrimary" type="button" onClick={() => setDeviceDetailsText(null)}>{tx("Close", "关闭")}</button>
          </div>
        </section>
      </div>}

      {activeFailureKey && failureDetails[activeFailureKey] && (() => {
        const failure = failureDetails[activeFailureKey];
        const report = formatFailureReport(failure, language);
        return (
          <div
            className="modalOverlay"
            role="presentation"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setActiveFailureKey(null);
            }}
          >
            <section className="errorDialog" role="dialog" aria-modal="true" aria-labelledby="failure-title">
              <div className="configHeader">
                <div>
                  <h2 className="configTitle" id="failure-title">{failure.title}</h2>
                  <p className="errorDialogSubtitle">{failure.device} · {failure.time}</p>
                </div>
                <button className="configCloseBtn" type="button" onClick={() => setActiveFailureKey(null)} aria-label={tx("Close details", "关闭详情")}>x</button>
              </div>
              <div className="errorDialogBody">
                <div className="errorContextGrid">
                  <div><span>{tx("Operation", "操作")}</span><strong>{failure.operation}</strong></div>
                  <div><span>{tx("Device", "设备")}</span><strong>{failure.device}</strong></div>
                  <div><span>{tx("Time", "时间")}</span><strong>{failure.time}</strong></div>
                  {failure.context.map((row, index) => (
                    <div key={`${row.label}-${index}`}><span>{row.label}</span><strong>{row.value}</strong></div>
                  ))}
                </div>
                {language === "en" && failure.translated && failure.translated !== failure.message && (
                  <div className="errorSection">
                    <div className="errorSectionTitle">{tx("Explanation", "原因说明")}</div>
                    <div className="errorTranslated">{failure.translated}</div>
                  </div>
                )}
                <div className="errorSection">
                  <div className="errorSectionTitle">{tx("Full error reported by the backend", "后端返回的完整错误")}</div>
                  <pre className="errorRaw">{failure.message}</pre>
                </div>
                {failure.hint && <div className="errorHint"><span>{tx("Suggestion", "排查建议")}</span>{failure.hint}</div>}
              </div>
              <div className="errorDialogFooter">
                <button
                  className="btn btnSecondary"
                  type="button"
                  onClick={async () => {
                    await copyText(report);
                    showToast(tx("Failure details copied", "失败详情已复制"));
                  }}
                >
                  {tx("Copy details", "复制详情")}
                </button>
                <button className="btn btnPrimary" type="button" onClick={() => setActiveFailureKey(null)}>{tx("Close", "关闭")}</button>
              </div>
            </section>
          </div>
        );
      })()}

      {toast && (
        <div
          className={`toast ${toast.tone === "error" ? "toastError" : ""} ${toast.detailKey ? "toastClickable" : ""}`}
          role="status"
          title={toast.detailKey ? tx("Click to see the full error", "点击查看完整错误") : undefined}
          onClick={() => {
            if (toast.detailKey && failureDetails[toast.detailKey]) setActiveFailureKey(toast.detailKey);
          }}
        >
          <span className="toastText">{toast.text}</span>
          {toast.detailKey && <span className="toastDetailHint">{tx("Details »", "详情 »")}</span>}
        </div>
      )}
    </div>
  );
}

export default App;

// ==================== 工具函数 ====================

function formatFileSize(size: number, language: Language): string {
  if (!Number.isFinite(size)) return "-";
  if (size >= 1048576) return `${(size / 1048576).toFixed(2)} M`;
  if (size >= 1024) return `${(size / 1024).toFixed(2)} KB`;
  return language === "en" ? `${size} bytes` : `${size} 字节`;
}

function deviceTypeName(device: LanDevice): string {
  return device.devinfo.trim() || String(device.devtype);
}

function deviceFlagValue(value: boolean | null | undefined): string {
  return typeof value === "boolean" ? String(value) : "";
}

function networkStatusValue(status: unknown): string {
  return typeof status === "number" || typeof status === "string" || typeof status === "boolean" ? String(status) : "";
}

function deviceFieldValue(device: LanDevice, column: DeviceColumn): string {
  const network = device.networks.find((item) => item.ip === device.ip);
  switch (column) {
    case "ip": return device.ip;
    case "devsn": return device.devsn;
    case "software": return device.software;
    case "type": return deviceTypeName(device);
    case "model": return device.deviceModel;
    case "cp": return device.cp;
    case "password": return deviceFlagValue(device.passEnabled);
    case "dhcp": return deviceFlagValue(network?.dhcp);
    case "network": return network?.type || "";
    case "protocol": return device.version;
    case "factory": return deviceFlagValue(device.factoryTest);
    case "mac": return device.mac;
    case "interface": return network?.ifName || "";
    case "status": return networkStatusValue(network?.status);
    case "netmask": return network?.netmask || "";
    case "gateway": return network?.gateway || "";
    case "dns": return network?.dns.join(", ") || "";
    case "port": return String(device.port);
    case "security": return deviceFlagValue(device.securityQuestions);
  }
}

function formatDeviceField(column: DeviceColumn, value: string, language: Language): string {
  const zh = language === "zh";
  if (!value || value === UNKNOWN_DEVICE_FIELD) return zh ? "未知" : "Unknown";
  if (column === "network") {
    if (value === "ether") return zh ? "有线" : "Ethernet";
    if (value === "wlan") return zh ? "无线" : "Wi-Fi";
  }
  if (column === "dhcp") return value === "true" ? "DHCP" : zh ? "静态 IP" : "Static IP";
  if (column === "password" || column === "security") return value === "true" ? (zh ? "已启用" : "Enabled") : (zh ? "未启用" : "Disabled");
  if (column === "factory") return value === "true" ? (zh ? "是" : "Yes") : (zh ? "否" : "No");
  return value;
}

function getStoredDeviceColumns(): DeviceColumn[] {
  try {
    const stored: unknown = JSON.parse(readStoredValue(DEVICE_COLUMNS_STORAGE_KEY) || "null");
    if (Array.isArray(stored)) return DEVICE_COLUMNS.filter((column) => stored.includes(column.key)).map((column) => column.key);
  } catch {
    // Invalid or older settings use the standard layout.
  }
  return DEFAULT_DEVICE_COLUMNS;
}

function makeDeviceKey(device: LanDevice): string {
  return `${device.devsn || device.mac || "device"}-${device.ip}`;
}

function extractErrorMessage(error: unknown): string {
  if (typeof error === "string") return error.trim();
  if (error instanceof Error) return error.message.trim();
  if (error && typeof error === "object") {
    const value = error as Record<string, unknown>;
    for (const key of ["message", "error", "detail", "msg", "reason"]) {
      const text = value[key];
      if (typeof text === "string" && text.trim()) return text.trim();
    }
    try {
      const serialized = JSON.stringify(error);
      return serialized && serialized !== "{}" ? serialized : "";
    } catch {
      return "";
    }
  }
  return "";
}

// Never hide the backend reason. Most Rust errors are written in Chinese, even
// when the UI is in English, so the old "Chinese => generic fallback" behaviour
// is exactly what made every failure show up as just "Upgrade failed".
function toErrorMessage(error: unknown, fallback: string, language: Language): string {
  const detail = extractErrorMessage(error);
  const unknown = language === "en" ? "no further details were returned" : "后端未返回更多细节";
  return `${fallback}: ${detail || unknown}`;
}

async function httpErrorDetail(res: Response, fallback: string, language: Language): Promise<string> {
  let body = "";
  try {
    body = (await res.text()).trim();
  } catch {
    // The status line alone is still useful information.
  }
  const status = `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ""}`;
  const detail = body ? body.slice(0, 400) : (language === "en" ? "empty response body" : "响应体为空");
  return `${fallback}: ${status} · ${detail}`;
}

function summarizeError(message: string, maxLength = 150): string {
  const firstLine = message.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? message.trim();
  return firstLine.length > maxLength ? `${firstLine.slice(0, maxLength - 1)}…` : firstLine;
}

function deviceActionLabel(action: string, language: Language): string {
  const labels: Record<string, [string, string]> = {
    activate: ["Activate device", "激活设备"],
    password: ["Change password", "修改密码"],
    reboot: ["Reboot device", "重启设备"],
    reset: ["Reset device", "重置设备"],
    network: ["Change IP", "修改 IP"],
    logs: ["Download logs", "日志下载"],
    upgrade: ["Upgrade device", "设备升级"],
  };
  const pair = labels[action] ?? [action, action];
  return language === "en" ? pair[0] : pair[1];
}

// The backend reports errors in Chinese. Give English-UI users a readable gloss
// while still keeping the exact raw message available in the details dialog.
const BACKEND_ERROR_GLOSSARY: Array<[string, string]> = [
  ["设备返回错误码", "device returned error code"],
  ["等待设备响应超时", "timed out waiting for device response"],
  ["命令重试 3 次后仍失败", "command failed after 3 retries"],
  ["无法读取升级文件", "cannot read upgrade package"],
  ["无法打开升级文件", "cannot open upgrade package"],
  ["读取升级文件失败", "failed to read upgrade package"],
  ["升级路径不是文件", "upgrade path is not a file"],
  ["无法识别升级包文件名", "cannot determine package file name"],
  ["设备未返回数据接收地址", "device did not return a data receiver address"],
  ["设备返回的 TCP 地址无效", "device returned an invalid TCP address"],
  ["连接设备文件端口失败", "failed to connect to the device data port"],
  ["发送升级文件失败", "failed to send upgrade package"],
  ["刷新升级数据失败", "failed to flush upgrade data"],
  ["发送广播回退命令失败", "failed to send broadcast fallback command"],
  ["发送子网广播失败", "failed to send subnet broadcast"],
  ["发送全局广播失败", "failed to send global broadcast"],
  ["接收搜索响应失败", "failed to receive discovery responses"],
  ["接收设备响应失败", "failed to receive device response"],
  ["发送命令失败", "failed to send command"],
  ["设备响应不是有效协议数据", "device response is not valid protocol data"],
  ["设备响应不是有效 JSON", "device response is not valid JSON"],
  ["设备响应 JSON 无效", "invalid JSON in device response"],
  ["设备响应长度不完整", "incomplete device response"],
  ["协议数据过大", "protocol payload too large"],
  ["找不到网卡地址", "network adapter not found"],
  ["读取网卡失败", "failed to read network adapters"],
  ["无法监听 UDP", "cannot listen on UDP"],
  ["无法连接 SSH", "cannot connect to SSH"],
  ["SSH 握手失败", "SSH handshake failed"],
  ["SSH 登录失败", "SSH login failed"],
  ["SSH 身份验证失败", "SSH authentication failed"],
  ["创建 SSH 会话失败", "failed to create SSH session"],
  ["启动 SFTP 失败", "failed to start SFTP"],
  ["创建远端升级目录失败", "failed to create remote upgrade directory"],
  ["通过 SFTP 上传升级文件失败", "SFTP upload failed"],
  ["读取远端升级文件信息失败", "failed to read remote file info"],
  ["刷新远端升级文件失败", "failed to flush remote upgrade file"],
  ["创建 SSH 命令通道失败", "failed to create SSH command channel"],
  ["执行 SSH 升级命令失败", "failed to execute SSH upgrade command"],
  ["SSH 升级命令启动失败", "SSH upgrade command failed to start"],
  ["SSH 升级命令未返回有效进程号", "SSH upgrade command returned no valid PID"],
  ["SFTP 上传不完整", "SFTP upload incomplete"],
  ["无法连接 FTP", "cannot connect to FTP"],
  ["FTP 登录失败，请检查设备密码", "FTP login failed, check the device password"],
  ["FTP 获取失败", "FTP download failed"],
  ["SSH 备用获取也失败", "SSH fallback also failed"],
  ["请选择有效的日志保存目录", "select a valid log destination"],
  ["设备接口调用失败", "device HTTP request failed"],
  ["读取设备响应失败", "failed to read device response"],
  ["设备操作失败", "device rejected the operation"],
  ["不支持的设备操作", "unsupported device operation"],
  ["当前协议文档未提供日志下载接口，无法安全执行", "log download is not supported by the current protocol"],
  ["新密码不能为空", "new password cannot be empty"],
  ["新旧密码均不能为空", "old and new passwords cannot be empty"],
  ["静态 IP、网关和 DNS 不能为空", "static IP, gateway and DNS cannot be empty"],
  ["命令连续重试 3 次仍失败", "command still failed after 3 retries"],
  ["开启数据接收", "open data receiver"],
  ["结束数据推送", "finish data transfer"],
  ["下发升级命令", "send upgrade command"],
  ["完整响应", "full response"],
  ["命令输出", "command output"],
  ["进程号", "PID"],
  ["请查看设备", "check device"],
  ["升级阶段", "upgrade stage"],
  ["升级包", "package"],
  ["升级失败", "upgrade failed"],
  ["操作失败", "operation failed"],
  ["协议版本", "protocol version"],
  ["本机出口 IP", "local outbound IP"],
  ["目标", "target"],
  ["网卡", "NIC"],
  ["协议", "protocol"],
  ["已尝试", "tried"],
  ["已发送", "sent"],
  ["字节", "bytes"],
  ["退出码", "exit code"],
  ["响应", "response"],
  ["原因", "reason"],
  ["方式", "method"],
  ["设备", "device"],
  ["升级", "upgrade"],
  ["失败", "failed"],
  ["（", " ("],
  ["）", ")"],
  ["，", ", "],
  ["：", ": "],
  ["；", "; "],
];

function localizeBackendError(message: string, language: Language): string {
  if (language !== "en") return message;
  return BACKEND_ERROR_GLOSSARY.reduce(
    (text, [chinese, english]) => text.split(chinese).join(english),
    message
  );
}

function failureHint(message: string, language: Language): string {
  const rules: Array<[RegExp, string, string]> = [
    [/错误码|密码|登录失败|身份验证|pass(word)?|530|authentication/i,
      "Check the device password (and whether the device is activated). An errcode or 530 usually means the credentials were rejected.",
      "请检查设备密码及设备是否已激活；错误码或 530 通常表示密码校验未通过。"],
    [/超时|timed out|timeout|无响应|retry|重试/i,
      "Check that the device is powered on, on the same LAN, and that Windows Firewall/UDP ports 37010–37012 and 37020 are allowed. Timeouts also happen when the device is busy rebooting.",
      "请确认设备在线、与本机同网段，且防火墙放通 UDP 37010–37012 和 37020；设备正在重启或繁忙时也会超时。"],
    [/无法读取升级文件|升级路径不是文件|无法打开升级文件|读取升级文件失败|cannot read upgrade|not a file/i,
      "Check that the UNC path of the package is reachable and that the file exists (open it in Explorer first).",
      "请确认升级包 UNC 路径可访问、文件存在（可先用在资源管理器中打开验证）。"],
    [/连接设备文件端口|Connection refused|连接被拒绝|TCP 地址|connect/i,
      "The device refused the data connection. Check the device IP/port it returned and any firewall between the PC and the device.",
      "设备拒绝了数据连接，请检查设备返回的数据端口以及本机到设备之间的防火墙。"],
    [/SFTP 上传不完整|空间|disk|space|不完整/i,
      "The transferred size does not match. Check free space on the device and retry with a stable wired connection.",
      "传输大小不一致，请检查设备剩余空间，并使用稳定的有线网络重试。"],
    [/SSH|sftp|22/i,
      "Verify that SSH (port 22) is enabled on this firmware and that the built-in SSH credentials still work.",
      "请确认该固件已开启 SSH（22 端口），且内置 SSH 凭据仍然有效。"],
    [/UDP|广播|网卡|adapter|37012|37020/i,
      "Select the physical NIC on the 192.168.x.x segment and allow LAN access for the app in Windows Firewall.",
      "请选择 192.168.x.x 网段的物理网卡，并在 Windows 防火墙中允许本工具访问局域网。"],
    [/HTTP|接口|JSON|8090/i,
      "The device web service on port 8090 did not answer as expected. Open the device web page to confirm it is alive.",
      "设备 8090 端口的 Web 服务响应异常，可先打开设备网页确认服务是否正常。"],
  ];
  const match = rules.find(([pattern]) => pattern.test(message));
  if (!match) return "";
  return language === "en" ? match[1] : match[2];
}

function formatFailureReport(failure: FailureDetail, language: Language): string {
  const en = language === "en";
  const lines = [
    failure.title,
    `${en ? "Operation" : "操作"}: ${failure.operation}`,
    `${en ? "Device" : "设备"}: ${failure.device}`,
    `${en ? "Time" : "时间"}: ${failure.time}`,
    ...failure.context.map((row) => `${row.label}: ${row.value}`),
  ];
  if (failure.translated && failure.translated !== failure.message) {
    lines.push(`${en ? "Explanation" : "原因说明"}: ${failure.translated}`);
  }
  lines.push(`${en ? "Raw error" : "原始错误"}:`, failure.message);
  if (failure.hint) lines.push(`${en ? "Suggestion" : "排查建议"}: ${failure.hint}`);
  return lines.join("\n");
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.left = "-9999px";
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    document.execCommand("copy");
    document.body.removeChild(textarea);
  }
}

function normalizeApiBase(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  return /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
}

function getStoredApiBase(): string {
  const stored = normalizeApiBase(readStoredValue(API_BASE_STORAGE_KEY) || "");
  return stored || DEFAULT_API_BASE;
}

function getStoredLanguage(): Language {
  return readStoredValue(LANGUAGE_STORAGE_KEY) === "zh" ? "zh" : "en";
}

function getStoredTheme(): AppTheme {
  const stored = readStoredValue(THEME_STORAGE_KEY);
  return stored === "eye" || stored === "dark" ? stored : "light";
}

function makeFavoriteKey(item: Pick<SearchResult, "path">): string {
  return item.path;
}

function createDefaultFavoriteFolder(): FavoriteFolder {
  return {
    id: DEFAULT_FAVORITE_FOLDER_ID,
    name: "默认",
    created_at: new Date().toISOString(),
    items: [],
  };
}

function getStoredFavoriteState(): FavoriteStorageState {
  try {
    const parsed = JSON.parse(readStoredValue(FAVORITES_STORAGE_KEY) || "");
    if (!parsed || typeof parsed !== "object") throw new Error("invalid favorites");

    const state = parsed as Partial<FavoriteStorageState>;
    const storedFolders = Array.isArray(state.folders) ? state.folders.filter(isStoredFavoriteFolder) : [];
    const hasDefault = storedFolders.some((folder) => folder.id === DEFAULT_FAVORITE_FOLDER_ID);
    const folders = hasDefault ? storedFolders : [createDefaultFavoriteFolder(), ...storedFolders];
    const activeFolderId = folders.some((folder) => folder.id === state.activeFolderId)
      ? state.activeFolderId!
      : DEFAULT_FAVORITE_FOLDER_ID;

    return { folders, activeFolderId };
  } catch {
    return {
      folders: [createDefaultFavoriteFolder()],
      activeFolderId: DEFAULT_FAVORITE_FOLDER_ID,
    };
  }
}

function saveFavoriteState(folders: FavoriteFolder[], activeFolderId: string) {
  writeStoredValue(FAVORITES_STORAGE_KEY, JSON.stringify({ folders, activeFolderId }));
}

function isStoredFavoriteFolder(value: unknown): value is FavoriteFolder {
  if (!value || typeof value !== "object") return false;
  const folder = value as Partial<FavoriteFolder>;

  return (
    typeof folder.id === "string" &&
    typeof folder.name === "string" &&
    typeof folder.created_at === "string" &&
    Array.isArray(folder.items) &&
    folder.items.every(isStoredFavorite)
  );
}

function isStoredFavorite(value: unknown): value is FavoriteItem {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<FavoriteItem>;

  return (
    typeof item.name === "string" &&
    typeof item.path === "string" &&
    typeof item.size === "number" &&
    typeof item.modification_time === "string" &&
    typeof item.is_directory === "boolean" &&
    typeof item.alias === "string"
  );
}

function getStoredFavoriteViewMode(): FavoriteViewMode {
  return readStoredValue(FAVORITE_VIEW_MODE_STORAGE_KEY) === "detail" ? "detail" : "compact";
}

function readStoredValue(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch (error) {
    console.warn(`Unable to read local setting: ${key}`, error);
    return null;
  }
}

function writeStoredValue(key: string, value: string): boolean {
  try {
    window.localStorage.setItem(key, value);
    return true;
  } catch (error) {
    console.warn(`Unable to save local setting: ${key}`, error);
    return false;
  }
}

function toPaginationState(data: SearchResponse, keyword: string): PaginationState {
  const limit = getPositiveNumber(data.limit, PAGE_SIZE);
  const offset = getNonNegativeNumber(data.offset, 0);
  const total = getNonNegativeNumber(data.total, data.items.length);

  return {
    total,
    limit,
    offset,
    hasMore: data.has_more || offset + data.items.length < total,
    keyword,
  };
}

function getPageNumber(pagination: PaginationState): number {
  const limit = getPositiveNumber(pagination.limit, PAGE_SIZE);
  const offset = getNonNegativeNumber(pagination.offset, 0);
  return Math.floor(offset / limit) + 1;
}

function formatPaginationSummary(pagination: PaginationState, currentCount: number, language: Language): string {
  if (pagination.total == null) {
    return language === "en" ? `${currentCount} on this page` : `当前页 ${currentCount} 条`;
  }

  if (pagination.total === 0) {
    return language === "en" ? "0 results" : "共 0 条结果";
  }

  const start = pagination.offset + 1;
  const end = Math.min(pagination.offset + currentCount, pagination.total);
  return language === "en"
    ? `${pagination.total} results · showing ${start}-${end}`
    : `共 ${pagination.total} 条，当前 ${start}-${end}`;
}

function getPositiveNumber(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function getNonNegativeNumber(value: number, fallback: number): number {
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function toScanStatusFromSearch(data: SearchResponse): ScanStatus {
  return {
    heartbeat_at: null,
    is_scanning: data.is_scanning,
    last_error: null,
    last_scan_finished_at: data.last_scan_finished_at,
    last_scan_id: data.last_scan_id,
    last_scan_started_at: data.last_scan_started_at,
    last_scan_status: data.last_scan_status,
    scan_token: null,
    scanning_pid: null,
    scanning_started_at: data.is_scanning ? data.last_scan_started_at : null,
  };
}

function formatCompactScanTime(value: string | null | undefined, language: Language): string {
  if (!value) return language === "en" ? "No scan" : "暂无";
  return value.slice(5, 16);
}

function getScanStatusTone(status: ScanStatus | null): string {
  if (status?.is_scanning || status?.last_scan_status === "running") return "running";
  if (status?.last_scan_status === "success") return "success";
  if (status?.last_scan_status === "failed") return "failed";
  return "unknown";
}

function formatFilePath(path: string): string {
  return CONFIG.UNC_PREFIX + path.replace(/\//g, "\\");
}

function getParentDir(path: string, separator: "/" | "\\"): string {
  const idx = path.lastIndexOf(separator);
  return idx <= 0 ? path : path.slice(0, idx);
}

function checkIsFile(path: string): boolean {
  const trimmed = path.trim();
  
  // 以斜线结尾的是文件夹
  if (trimmed.endsWith("/") || trimmed.endsWith("\\")) {
    return false;
  }
  
  // 获取最后一部分
  const lastPart = trimmed.split(/[/\\]/).pop() || "";
  const dotIndex = lastPart.lastIndexOf(".");
  
  // 没有扩展名或扩展名无效的是文件夹
  return dotIndex > 0 && dotIndex < lastPart.length - 1;
}

// ==================== 网络共享相关 ====================

async function convertUncToLocalPath(uncPath: string): Promise<string | null> {
  // 不是 UNC 路径，直接返回
  if (!uncPath.startsWith("\\\\")) {
    return uncPath;
  }

  // 检查路径前缀
  if (!uncPath.startsWith(CONFIG.UNC_PREFIX)) {
    return null;
  }

  // 转换路径
  const relativePath = uncPath.slice(CONFIG.UNC_PREFIX.length);
  return `${CONFIG.MOUNT_POINT}/${relativePath.replace(/\\/g, "/")}`;
}

// ==================== 组件 ====================

function CopyButton({ uncPath, language }: { uncPath: string; language: Language }) {
  const [localPath, setLocalPath] = useState<string | null>(null);
  const platform = detectPlatform();

  useEffect(() => {
    if (platform === "macos") {
      convertUncToLocalPath(uncPath).then(setLocalPath);
    }
  }, [uncPath, platform]);

  async function handleCopy() {
    const textToCopy = platform === "macos" && localPath ? localPath : uncPath;
    await copyText(textToCopy);
    if (globalShowToast) {
      globalShowToast(language === "en" ? "Path copied" : "路径已复制");
    }
  }

  return (
    <button className="actionIconButton" type="button" onClick={handleCopy} aria-label={language === "en" ? "Copy path" : "复制路径"} title={language === "en" ? "Copy path" : "复制路径"}>
      ⧉
    </button>
  );
}

function DesktopOpenButton({ onOpen, disabled, language }: { onOpen: () => void; disabled?: boolean; language: Language }) {
  const platform = detectPlatform();
  if (platform !== "windows" && platform !== "macos") return null;
  
  return (
    <button className="actionIconButton" type="button" onClick={onOpen} disabled={disabled} aria-label={language === "en" ? "Open" : "打开"} title={language === "en" ? "Open" : "打开"}>
      ↗
    </button>
  );
}

function detectPlatform(): "windows" | "macos" | "other" {
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes("windows")) return "windows";
  if (ua.includes("mac os x") || ua.includes("macintosh") || ua.includes("darwin")) return "macos";
  if (navigator.platform.toLowerCase().includes("mac")) return "macos";
  return "other";
}
