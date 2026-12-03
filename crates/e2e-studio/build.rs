fn main() {
    // UI 未ビルドでも rust-embed がコンパイルエラーにならないようディレクトリを保証する
    let _ = std::fs::create_dir_all("../../ui/dist");
    println!("cargo:rerun-if-changed=../../ui/dist");
}
