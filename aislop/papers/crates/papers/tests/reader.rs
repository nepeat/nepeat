//! The reader service with a file that takes too long. It needs the same files as the tests of `page-reader`.

use reqwest::{StatusCode, blocking::Client};
use std::{
    fs,
    process::{Child, Command},
    time::{Duration, Instant},
};

struct Service {
    child: Child,
    url: String,
}

impl Drop for Service {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Service {
    fn start(seconds: u32) -> Self {
        let port = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let child = Command::new(env!("CARGO_BIN_EXE_papers"))
            .arg("reader")
            .env("PAPERS_LISTEN", format!("127.0.0.1:{port}"))
            .env("READER_SECONDS", seconds.to_string())
            .spawn()
            .unwrap();
        let service = Self {
            child,
            url: format!("http://127.0.0.1:{port}"),
        };
        let start = Instant::now();
        while reqwest::blocking::get(format!("{}/healthz", service.url)).is_err() {
            assert!(start.elapsed() < Duration::from_secs(120), "the reader does not start");
            std::thread::sleep(Duration::from_millis(200));
        }
        service
    }

    fn read(&self, name: &str, pages: &str) -> (StatusCode, String) {
        let file = fs::read(format!("{}/tests/papers/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap();
        let http = Client::builder().timeout(Duration::from_secs(120)).build().unwrap();
        let sent = http
            .post(format!("{}/read?{pages}", self.url))
            .body(file)
            .send()
            .unwrap();
        (sent.status(), sent.text().unwrap())
    }
}

#[test]
fn a_new_photo_supplies_the_grid_for_drawing_and_moving_saved_places() {
    use serde_json::Value;
    let service = Service::start(120);
    let (status, body) = service.read("vet-bill.jpg", "from=1&to=1");
    assert_eq!(status, StatusCode::OK);
    let reading: Value = serde_json::from_str(&body).unwrap();
    let grid = reading["pages"][0]["scan"].as_str().unwrap();
    assert!(grid.starts_with("5:{"));
    let file = include_bytes!("papers/vet-bill.jpg");
    let client = Client::new();
    let picture = |layout: &str| {
        client
            .post(format!("{}/picture?page=1&thumb=true", service.url))
            .query(&[("layout", layout)])
            .body(file.to_vec())
            .send()
            .unwrap()
    };
    let drawn: Value = picture(grid).error_for_status().unwrap().json().unwrap();
    assert_eq!(drawn["layout"], grid);
    assert_eq!(drawn["geometry"], "Stored");
    assert!(!picture("5:missing").status().is_success());
    let legacy: Value = picture("").error_for_status().unwrap().json().unwrap();
    let old: Value = picture("4").error_for_status().unwrap().json().unwrap();
    assert_eq!(legacy["image"], old["image"]);
    let mut request = vec![];
    let map = serde_json::to_vec(&(true, grid)).unwrap();
    for part in [b"[[[0.2,0.2],[0.4,0.2],[0.4,0.3],[0.2,0.3]]]".as_slice(), &map, file] {
        request.extend((part.len() as u32).to_le_bytes());
        request.extend(part);
    }
    let answer: Value = client
        .post(format!("{}/remap?page=1", service.url))
        .body(request)
        .send()
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .unwrap();
    assert_eq!(answer[0]["version"], "5");
    assert_eq!(answer[1][0].as_array().unwrap().len(), 4);
}

#[test]
fn original_layout_is_read_in_the_coordinates_of_the_uncropped_picture() {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use serde_json::Value;
    let service = Service::start(120);
    let client = Client::new();
    let version = client
        .get(format!("{}/healthz", service.url))
        .send()
        .unwrap()
        .json::<Value>()
        .unwrap();
    let turned = image::load_from_memory(include_bytes!("papers/vet-bill.jpg"))
        .unwrap()
        .rotate90();
    let mut file = std::io::Cursor::new(vec![]);
    turned.write_to(&mut file, image::ImageFormat::Png).unwrap();
    let picture = |query: &str| {
        client
            .post(format!("{}/picture?page=1&thumb=true&{query}", service.url))
            .body(file.get_ref().clone())
            .send()
            .unwrap()
            .error_for_status()
            .unwrap()
    };
    let layout = |original| {
        picture(&format!(
            "original={original}&layout={}",
            version["version"].as_str().unwrap()
        ))
        .json::<Value>()
        .unwrap()
    };
    assert_eq!(layout(false)["geometry"], "Stored");
    let original = layout(true);
    let image = STANDARD.decode(original["image"].as_str().unwrap()).unwrap();
    assert_eq!(image, picture("original=true").bytes().unwrap());
    let other = STANDARD.decode(original["other"].as_str().unwrap()).unwrap();
    let size = |jpeg: &[u8]| image::load_from_memory(jpeg).unwrap().width();
    assert_eq!((size(&image), size(&other)), (500, 1800));
    let legacy = picture("layout=1").json::<Value>().unwrap();
    assert_eq!(legacy["geometry"], "Stored");
    assert_eq!(legacy["image"], original["image"]);
    let lines = original["geometry"]["Original"].as_array().unwrap();
    let title = lines
        .iter()
        .find(|line| line["text"].as_str().unwrap().contains("Cedarline Billing"))
        .unwrap();
    assert!(title["quad"][0][0].as_f64().unwrap() > 0.7);
}

#[test]
fn a_file_that_takes_too_long_does_not_stop_the_next_one() {
    let service = Service::start(1);
    let (status, why) = service.read("long-scan.pdf", "from=1&to=14");
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(why.contains("stopped after 1 seconds"), "{why}");
    let (status, text) = service.read("manual.pdf", "from=40&to=40");
    assert_eq!(status, StatusCode::OK, "{text}");
    assert!(text.contains("page 40"));
}

#[test]
fn a_process_that_dies_costs_one_file() {
    let service = Service::start(120);
    let pid = service.child.id();
    let children = fs::read_to_string(format!("/proc/{pid}/task/{pid}/children")).unwrap();
    // Tokio may start it from another thread, so all of them are asked.
    let children = if children.trim().is_empty() {
        let tasks = fs::read_dir(format!("/proc/{pid}/task")).unwrap();
        let of = |task: fs::DirEntry| fs::read_to_string(task.path().join("children")).unwrap_or_default();
        tasks.map(|task| of(task.unwrap())).collect::<String>()
    } else {
        children
    };
    let killer = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(1));
        assert!(
            Command::new("kill")
                .args(["-9", children.trim()])
                .status()
                .unwrap()
                .success()
        );
    });
    let (status, why) = service.read("long-scan.pdf", "from=1&to=14");
    killer.join().unwrap();
    assert_eq!(
        (status, why.contains("fell over")),
        (StatusCode::UNPROCESSABLE_ENTITY, true),
        "{why}"
    );
    assert_eq!(service.read("manual.pdf", "from=40&to=40").0, StatusCode::OK);
}

#[test]
fn a_page_is_drawn_while_a_scan_is_read() {
    let service = Service::start(120);
    let file = fs::read(format!("{}/tests/papers/rent-letter.pdf", env!("CARGO_MANIFEST_DIR"))).unwrap();
    std::thread::scope(|scope| {
        let scan = scope.spawn(|| service.read("long-scan.pdf", "from=1&to=14"));
        std::thread::sleep(Duration::from_secs(1));
        let drawn = Client::new()
            .post(format!("{}/picture?page=1&thumb=true", service.url))
            .body(file)
            .send()
            .unwrap();
        assert_eq!(drawn.status(), StatusCode::OK);
        assert!(drawn.bytes().unwrap().starts_with(&[0xff, 0xd8]));
        assert!(!scan.is_finished(), "the page came after the scan");
        assert_eq!(scan.join().unwrap().0, StatusCode::OK);
    });
}
