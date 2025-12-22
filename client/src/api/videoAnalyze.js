// videoAnalyze.js
export async function analyzeImage(file) {
    if (!file) throw new Error("No file selected");

    const fd = new FormData();

    // どっちのキー要求でも通す（サーバー側が image / file どっちでも拾える）
    fd.append("image", file, file.name || "image.jpg");
    fd.append("file", file, file.name || "image.jpg");

    const res = await fetch("/analyze", {
        method: "POST",
        body: fd,
        // 重要：headers に Content-Type を絶対書かない（boundary が壊れる）
    });

    const text = await res.text();

    let json = null;
    try {
        json = JSON.parse(text);
    } catch {
        json = { raw: text };
    }

    if (!res.ok) {
        const detail =
            (json && (json.detail || json.error || json.message)) ||
            (json && json.raw) ||
            "";
        throw new Error(`APIエラー: ${res.status} ${res.statusText}${detail ? `\n${detail}` : ""}`);
    }

    return json;
}
