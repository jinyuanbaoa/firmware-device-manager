use std::{env, process};

fn required(args: &[String], index: usize, name: &str) -> String {
    args.get(index).cloned().unwrap_or_else(|| {
        eprintln!("missing argument: {name}");
        process::exit(2);
    })
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let password = match env::var("UFACE_DEVICE_PASSWORD") {
        Ok(value) if !value.is_empty() => value,
        _ => {
            eprintln!("Please set the UFACE_DEVICE_PASSWORD environment variable to your device password and run device-tool again.");
            process::exit(2);
        }
    };
    let result = match args.get(1).map(String::as_str) {
        Some("upgrade") => firmware_search_lib::cli_upgrade_device(
            required(&args, 2, "device_ip"),
            required(&args, 3, "device_port").parse().unwrap_or_else(|_| {
                eprintln!("device_port must be a number");
                process::exit(2);
            }),
            required(&args, 4, "devsn"),
            required(&args, 5, "devtype").parse().unwrap_or_else(|_| {
                eprintln!("devtype must be a number");
                process::exit(2);
            }),
            required(&args, 6, "mac"),
            required(&args, 7, "version"),
            required(&args, 8, "file_path"),
            password,
        ),
        Some("logs") => firmware_search_lib::cli_download_logs(
            required(&args, 2, "device_ip"),
            required(&args, 3, "devsn"),
            password,
            required(&args, 4, "destination"),
        ),
        _ => {
            eprintln!("usage: device-tool upgrade <ip> <port> <sn> <type> <mac> <version> <file> | logs <ip> <sn> <destination>");
            process::exit(2);
        }
    };

    match result {
        Ok(value) => println!("{value}"),
        Err(error) => {
            eprintln!("{error}");
            process::exit(1);
        }
    }
}
