import React, { useMemo, useRef, useState, useEffect } from "react";
import "./App.css";

// CRA の proxy を使うなら空でOK（例: package.json に "proxy": "http://localhost:3000"）
const API_BASE = process.env.REACT_APP_API_BASE || "";
const ANALYZE_PATH = "/analyze";

function joinUrl(base, path) {
  if (!path) return "";
  if (typeof path === "string" && (path.startsWith("http://") || path.startsWith("https://") || path.startsWith("data:"))) {
    return path;
  }
  const b = String(base || "").replace(/\/+$/, "");
  const p = String(path || "");
  if (!b) return p.startsWith("/") ? p : `/${p}`;
  return `${b}${p.startsWith("/") ? "" : "/"}${p}`;
}

function toDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ""));
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

// 返却JSONから「画像URLっぽいもの」をできるだけ拾う
function pickImageUrlFromAny(json) {
  if (!json || typeof json !== "object") return null;

  // 直で来るパターン
  const direct =
    json.image_url || // ★今回ここが本命
    json.imageUrl ||
    json.path ||
    json.imageResultUrl ||
    json.url;

  if (direct) return direct;

  // ネストして来るパターンも拾う
  const nested =
    json.result?.image_url ||
    json.result?.path ||
    json.data?.image_url ||
    json.data?.path;

  return nested || null;
}

export default function App() {
  useEffect(() => {
    document.title = "MiDaS 深度推定";
  }, []);

  // ---- UI / API ----
  const [loading, setLoading] = useState(false);
  const [analyzeStatus, setAnalyzeStatus] = useState("idle"); // idle | success | error
  const [error, setError] = useState("");
  const [lastResponse, setLastResponse] = useState(null);

  const [imageFile, setImageFile] = useState(null);
  const [originalUrl, setOriginalUrl] = useState(null); // クリック計測用に元画像を表示
  const [imageResultUrl, setImageResultUrl] = useState(null); // 深度画像URL

  // ---- Measuring (A4 / calib / measure) ----
  // ※ここが “二重宣言” になると地獄。必ず1セットだけにする。
  const imageRef = useRef(null);

  const [mode, setMode] = useState("calib"); // calib | measure | a4w | a4h
  const [points, setPoints] = useState([]); // [{x,y}] natural px
  const [realDistanceCm, setRealDistanceCm] = useState("30"); // calib/measure用。a4は自動セット
  const [imgNaturalW, setImgNaturalW] = useState(null);
  const [imgNaturalH, setImgNaturalH] = useState(null);

  // モード切替でA4の基準長を自動セット
  useEffect(() => {
    if (mode === "a4w") setRealDistanceCm("21"); // A4 幅 21cm
    if (mode === "a4h") setRealDistanceCm("29.7"); // A4 高さ 29.7cm
  }, [mode]);

  const pixelDistance = useMemo(() => {
    if (points.length !== 2) return null;
    const dx = points[0].x - points[1].x;
    const dy = points[0].y - points[1].y;
    return Math.sqrt(dx * dx + dy * dy);
  }, [points]);

  const cmPerPx = useMemo(() => {
    const rd = Number(realDistanceCm);
    if (!pixelDistance || !Number.isFinite(pixelDistance) || pixelDistance <= 0) return null;
    if (!Number.isFinite(rd) || rd <= 0) return null;
    return rd / pixelDistance;
  }, [pixelDistance, realDistanceCm]);

  const widthCm = useMemo(() => {
    if (!cmPerPx || !imgNaturalW) return null;
    return imgNaturalW * cmPerPx;
  }, [cmPerPx, imgNaturalW]);

  const heightCm = useMemo(() => {
    if (!cmPerPx || !imgNaturalH) return null;
    return imgNaturalH * cmPerPx;
  }, [cmPerPx, imgNaturalH]);

  const measuredDistanceCm = useMemo(() => {
    if (!cmPerPx || !pixelDistance) return null;
    return pixelDistance * cmPerPx;
  }, [cmPerPx, pixelDistance]);

  function resetPoints() {
    setPoints([]);
  }

  function handleImgLoad(e) {
    const img = e.target;
    if (!img) return;
    setImgNaturalW(img.naturalWidth || null);
    setImgNaturalH(img.naturalHeight || null);
  }

  function handleImageClick(e) {
    if (!imageRef.current) return;

    const img = imageRef.current;
    const rect = img.getBoundingClientRect();

    // 表示上の座標（CSS px）
    const clickX = e.clientX - rect.left;
    const clickY = e.clientY - rect.top;

    // natural px に変換
    const nx = (clickX / rect.width) * img.naturalWidth;
    const ny = (clickY / rect.height) * img.naturalHeight;

    setPoints((prev) => {
      if (prev.length >= 2) return [{ x: nx, y: ny }]; // 3回目はリセットして1点目から
      return [...prev, { x: nx, y: ny }];
    });
  }

  async function handleAnalyzeImage() {
    setError("");
    setAnalyzeStatus("idle");
    setLastResponse(null);
    setImageResultUrl(null);

    if (!imageFile) {
      setError("ファイルが選択されていません");
      setAnalyzeStatus("error");
      return;
    }

    setLoading(true);
    const started = performance.now();

    try {
      const dataUrl = await toDataUrl(imageFile);
      const base64 = String(dataUrl).includes(",") ? String(dataUrl).split(",")[1] : String(dataUrl);

      const url = joinUrl(API_BASE, ANALYZE_PATH);

      // multipart/form-data で送る（←これが本命）
      const file = imageFile;
      if (!file) { setError("ファイル未選択"); return; }

      const fd = new FormData();
      fd.append("image", file, file.name || "image.jpg");

      const res = await fetch("/analyze", {
        method: "POST",
        body: fd,
      });

      const text = await res.text();
      let json = {};
      try { json = JSON.parse(text); } catch { }

      if (!res.ok) {
        throw new Error(json.detail || json.error || json.message || text || `HTTP ${res.status}`);
      }


      // 画像URL拾う（jsonが無い/形式違いでも拾えるようにしてる前提）
      const picked = pickImageUrlFromAny(json);
      setLastResponse(json);
      if (!picked) {
        setError("解析レスポンスに結果画像パスがありません（path / imageResultUrl / url 等が見つからない）");
        setAnalyzeStatus("error");
        return;
      }

      setImageResultUrl(joinUrl(API_BASE, picked));
      setAnalyzeStatus("success");

    } catch (e) {
      setError(String(e?.message || e));
      setAnalyzeStatus("error");
    } finally {
      const elapsed = Math.round(performance.now() - started);
      // ここはログだけ。必要ならUIに出してもOK
      // console.log("analyze elapsed(ms):", elapsed);
      setLoading(false);
    }
  }

  const fmt = (v, d = 2) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return "--";
    return n.toFixed(d);
  };

  return (
    <div className="app-container" style={{ padding: 20, maxWidth: 920 }}>
      <h1>MiDaS 深度推定</h1>

      {/* ファイル */}
      <div style={{ marginTop: 12 }}>
        <input
          type="file"
          accept="image/png,image/jpeg"
          onChange={(e) => {
            const f = e.target.files?.[0] || null;
            setImageFile(f);
            setError("");
            setAnalyzeStatus("idle");
            resetPoints();
            setImgNaturalW(null);
            setImgNaturalH(null);

            // 元画像URL（クリック計測用）
            setOriginalUrl(f ? URL.createObjectURL(f) : null);

            // 深度結果は一旦消す
            setImageResultUrl(null);
            setLastResponse(null); // ファイル選択したらデバッグをクリア
          }}
        />
      </div>

      {/* 解析ボタン */}
      <div style={{ marginTop: 8 }}>
        <button onClick={handleAnalyzeImage} disabled={loading || !imageFile}>
          深度画像を生成
        </button>
        {loading && <span style={{ marginLeft: 8 }}>解析中...</span>}
        <span style={{ marginLeft: 12 }}>
          {analyzeStatus === "success" ? "✅ success" : analyzeStatus === "error" ? "❌ error" : ""}
        </span>
      </div>

      {/* モード */}
      <div style={{ marginTop: 10 }}>
        <label style={{ marginRight: 12 }}>
          <input type="radio" checked={mode === "calib"} onChange={() => setMode("calib")} /> キャリブレーション
        </label>
        <label style={{ marginRight: 12 }}>
          <input type="radio" checked={mode === "measure"} onChange={() => setMode("measure")} /> 測定
        </label>
        <label style={{ marginRight: 12 }}>
          <input type="radio" checked={mode === "a4w"} onChange={() => setMode("a4w")} /> A4幅(21cm)
        </label>
        <label style={{ marginRight: 12 }}>
          <input type="radio" checked={mode === "a4h"} onChange={() => setMode("a4h")} /> A4高さ(29.7cm)
        </label>
        <button style={{ marginLeft: 12 }} onClick={resetPoints}>
          クリック点リセット
        </button>
      </div>

      {/* 基準長 */}
      <div style={{ marginTop: 8 }}>
        実距離(cm):{" "}
        <input
          type="number"
          value={realDistanceCm}
          onChange={(e) => setRealDistanceCm(e.target.value)}
          style={{ width: 120 }}
          disabled={mode === "a4w" || mode === "a4h"}
        />
        <span style={{ marginLeft: 10, opacity: 0.8 }}>(2点クリックで px距離 → cm/px を算出)</span>
      </div>

      {/* エラー表示 */}
      {error && (
        <div style={{ marginTop: 10, border: "1px solid #f55", padding: 12, borderRadius: 8 }}>
          <div style={{ fontWeight: 700 }}>エラー</div>
          <div>{error}</div>
        </div>
      )}

      {/* 画像表示（クリック対象は “元画像” を優先） */}
      <div style={{ marginTop: 16 }}>
        <div style={{ fontWeight: "bold", marginBottom: 6 }}>
          クリック対象（元画像）— モード: {mode}
        </div>

        {(originalUrl || imageResultUrl) && (
          <div style={{ position: "relative", display: "inline-block" }}>
            {/* 赤点表示 */}
            <div style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
              {points.map((p, i) => {
                // natural -> 表示位置に変換
                const img = imageRef.current;
                if (!img) return null;
                const rect = img.getBoundingClientRect();
                const left = (p.x / img.naturalWidth) * rect.width;
                const top = (p.y / img.naturalHeight) * rect.height;
                return (
                  <div
                    key={i}
                    style={{
                      position: "absolute",
                      left: left - 6,
                      top: top - 6,
                      width: 12,
                      height: 12,
                      border: "2px solid red",
                      borderRadius: "50%",
                      boxSizing: "border-box",
                    }}
                  />
                );
              })}
            </div>

            <img
              ref={imageRef}
              src={originalUrl || imageResultUrl}
              alt="source image"
              onLoad={handleImgLoad}
              onClick={handleImageClick}
              style={{
                maxWidth: "100%",
                border: "1px solid #ccc",
                cursor: "crosshair",
                userSelect: "none",
                display: "block",
              }}
            />
          </div>
        )}
      </div>

      {/* 計測結果 */}
      <div style={{ marginTop: 10 }}>
        <div>クリック点: {points.length}/2</div>
        <div>px距離: {pixelDistance ? fmt(pixelDistance, 1) : "--"}</div>
        <div>cm/px: {cmPerPx ? fmt(cmPerPx, 6) : "--"}</div>

        <div style={{ marginTop: 6 }}>
          幅(cm): {widthCm ? fmt(widthCm, 2) : "--"}　/　高さ(cm): {heightCm ? fmt(heightCm, 2) : "--"}
        </div>

        {mode === "measure" && (
          <div style={{ marginTop: 6 }}>
            測定距離(cm): {measuredDistanceCm ? fmt(measuredDistanceCm, 2) : "--"}
          </div>
        )}
      </div>

      {/* 深度結果画像（参考表示） */}
      {imageResultUrl && (
        <div style={{ marginTop: 16 }}>
          <div style={{ fontWeight: "bold", marginBottom: 6 }}>深度画像（参考表示）</div>
          <img
            src={imageResultUrl}
            alt="depth result"
            style={{
              maxWidth: "100%",
              border: "1px solid #ccc",
              display: "block",
            }}
          />
        </div>
      )}

      {/* 返却JSON（鍵が違う時にここを見るだけで特定できる） */}
      <div style={{ marginTop: 16, border: "1px solid #444", padding: 12, borderRadius: 8 }}>
        <div style={{ fontWeight: 700, marginBottom: 6 }}>解析レスポンスJSON（デバッグ）</div>
        <pre style={{ margin: 0, whiteSpace: "pre-wrap", wordBreak: "break-word", fontSize: 12 }}>
          {lastResponse ? JSON.stringify(lastResponse, null, 2) : "(まだありません)"}
        </pre>
      </div>
    </div>
  );
}
