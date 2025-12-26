import React, { useMemo, useRef, useState, useEffect } from "react";
import "./App.css";

// CRA の proxy を使うなら空でOK（例: package.json に "proxy": "http://localhost:3000"）
const API_BASE = process.env.REACT_APP_API_BASE || "";
const ANALYZE_PATH = "/analyze";
// ===== Homography (4点→平面変換) =====
function solveLinearSystem(A, b) {
  // ガウス消去（A: n×n, b: n）
  const n = A.length;
  const M = A.map((row, i) => row.slice().concat([b[i]]));

  for (let col = 0; col < n; col++) {
    // pivot
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    }
    if (Math.abs(M[pivot][col]) < 1e-12) throw new Error("Homography solve failed (singular).");
    [M[col], M[pivot]] = [M[pivot], M[col]];

    // normalize
    const div = M[col][col];
    for (let c = col; c <= n; c++) M[col][c] /= div;

    // eliminate
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let c = col; c <= n; c++) M[r][c] -= factor * M[col][c];
    }
  }

  return M.map(row => row[n]);
}

function computeHomography(srcPts, dstPts) {
  // srcPts: [{x,y}]*4 (画像ピクセル)
  // dstPts: [{x,y}]*4 (平面cm座標)
  // Hは 3x3、h33=1固定、未知数8個を解く
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const x = srcPts[i].x, y = srcPts[i].y;
    const X = dstPts[i].x, Y = dstPts[i].y;

    // [h11 h12 h13 h21 h22 h23 h31 h32]^T
    A.push([x, y, 1, 0, 0, 0, -x * X, -y * X]);
    b.push(X);
    A.push([0, 0, 0, x, y, 1, -x * Y, -y * Y]);
    b.push(Y);
  }
  let h;
  try {
    h = solveLinearSystem(A, b);
  } catch (e) {
    console.warn("Homography solve failed (singular)", e);
    return null; // ★落とさない
  }

  if (!h || h.length < 8 || h.some((v) => !Number.isFinite(v))) {
    return null;
  }

  return [
    [h[0], h[1], h[2]],
    [h[3], h[4], h[5]],
    [h[6], h[7], 1],
  ];
}
// ===== ここから追加（applyHomography の直後 / joinUrl の直前）=====

const triArea2 = (a, b, c) =>
  Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));

const isValid4Pts = (pts) => {
  if (!pts || pts.length !== 4) return false;

  // 同一点（ほぼ同一点も）を弾く：丸めて判定
  const key = pts.map((p) => `${Math.round(p.x)}_${Math.round(p.y)}`);
  if (new Set(key).size !== 4) return false;

  // 3点が一直線に近い（退化）を弾く
  const eps = 1e-2;
  for (let i = 0; i < 4; i++) {
    for (let j = i + 1; j < 4; j++) {
      for (let k = j + 1; k < 4; k++) {
        if (triArea2(pts[i], pts[j], pts[k]) < eps) return false;
      }
    }
  }
  return true;
};

function safeComputeHomography(srcPts, dstPts) {
  try {
    if (!isValid4Pts(srcPts) || !isValid4Pts(dstPts)) return null;
    return computeHomography(srcPts, dstPts);
  } catch (e) {
    console.warn("Homography failed:", e);
    return null;
  }
}

// ===== ここまで追加 =====
function applyHomography(H, p) {
  if (!H) return null;

  const x = p.x, y = p.y;
  const denom = H[2][0] * x + H[2][1] * y + H[2][2];
  if (!Number.isFinite(denom) || Math.abs(denom) < 1e-9) return null;

  const X = (H[0][0] * x + H[0][1] * y + H[0][2]) / denom;
  const Y = (H[1][0] * x + H[1][1] * y + H[1][2]) / denom;

  if (!Number.isFinite(X) || !Number.isFinite(Y)) return null;
  return { x: X, y: Y };
}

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
  const [floorPts, setFloorPts] = useState([]);
  const [floorMeasurePts, setFloorMeasurePts] = useState([]); // 2点
  const [isLocked, setIsLocked] = useState(false);
  const activePts =
    mode === "floor" ? floorPts :
      mode === "measure" ? floorMeasurePts :
        points; // calib / a4w / a4h
  const maxPts = mode === "floor" ? 4 : 2;

  useEffect(() => {
    setIsLocked(false);
  }, [mode]);
  // --- Reset helpers ---
  const resetActivePoints = () => {
    if (mode === "floor") {
      setFloorPts([]);
      return;
    }
    if (mode === "measure") {
      setFloorMeasurePts([]);
      setIsLocked(false);
      return;
    }
    // calib / a4w / a4h
    setPoints([]);
  };
  // --- Measure helpers ---
  const resetMeasure = () => {
    setFloorMeasurePts([]);
    setIsLocked(false);
  };

  const resetAll = () => {
    setPoints([]);
    setFloorPts([]);
    setFloorMeasurePts([]);
    setIsLocked(false);
  };

  const clearResultOnly = () => {
    // 結果画像だけ消したい（変数名が違うなら合わせて）
    setImageResultUrl?.(null);
    // もし他にも結果系があればここに追加（例：setLastResponse(null) など）
  };
    
  const [realDistanceCm, setRealDistanceCm] = useState("30"); // calib/measure用。a4は自動セット
  const [imgNaturalW, setImgNaturalW] = useState(null);
  const [imgNaturalH, setImgNaturalH] = useState(null);
  // ====== 床4点キャリブ（ホモグラフィ）用 state ======
  const [floorWidthCm, setFloorWidthCm] = useState("300");  // 床の横(cm) ※例
  const [floorHeightCm, setFloorHeightCm] = useState("200"); // 床の縦(cm) ※例
  
  // モード切替でA4の基準長を自動セット
  useEffect(() => {
    if (mode === "a4w") setRealDistanceCm("21"); // A4 幅 21cm
    if (mode === "a4h") setRealDistanceCm("29.7"); // A4 高さ 29.7cm
  }, [mode]);

  const pixelDistance = useMemo(() => {
    if (activePts.length < 2) return null;
    const dx = activePts[0].x - activePts[1].x;
    const dy = activePts[0].y - activePts[1].y;
    return Math.sqrt(dx * dx + dy * dy);
  }, [activePts]);

  const cmPerPx = useMemo(() => {
    const rd = Number(realDistanceCm);
    if (!pixelDistance || !Number.isFinite(pixelDistance) || pixelDistance <= 0) return null;
    if (!Number.isFinite(rd) || rd <= 0) return null;
    return rd / pixelDistance;
  }, [pixelDistance, realDistanceCm]);

  const widthCm = useMemo(() => {
    if (cmPerPx == null || !imgNaturalW) return null;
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

  const floorH = useMemo(() => {
    if (floorPts.length !== 4) return null;

    const W = Number(floorWidthCm);
    const H = Number(floorHeightCm);
    if (!Number.isFinite(W) || !Number.isFinite(H) || W <= 0 || H <= 0) return null;

    // クリック4点（画像px座標）
    const src = floorPts;

    // 床の実寸座標（cm） ※順番が超重要
    // クリック順：左上→右上→右下→左下 に合わせる
    const dst = [
      { x: 0, y: 0 },
      { x: W, y: 0 },
      { x: W, y: H },
      { x: 0, y: H },
    ];

    return computeHomography(src, dst); // 1)で貼った関数名に合わせる
  }, [floorPts, floorWidthCm, floorHeightCm]);


  function resetPoints() {
    if (mode === "floor") setFloorPts([]);
    else if (mode === "measure") setFloorMeasurePts([]);
    else setPoints([]);
  }


  function resetFloor() {
    setFloorPts([]);
    setFloorMeasurePts([]);
  }


  function handleImgLoad(e) {
    const img = e.target;
    if (!img) return;
    setImgNaturalW(img.naturalWidth || null);
    setImgNaturalH(img.naturalHeight || null);
  }

  function handleImageClick(e) {
    if (!imageRef.current) return;
    if (mode === "measure" && isLocked) return;

    const img = imageRef.current;
    const rect = img.getBoundingClientRect();

    // 表示上の座標（CSS px）
    const clickX = e.clientX - rect.left;
    const clickY = e.clientY - rect.top;

    // natural px に変換
    const nx = (clickX / rect.width) * img.naturalWidth;
    const ny = (clickY / rect.height) * img.naturalHeight;    // ここまでで nx, ny が取れている前提
    // 1) 2点キャリブ（A4幅/高さもここ）
    if (mode === "calib" || mode === "a4w" || mode === "a4h") {
      setPoints((prev) => (prev.length >= 2 ? [{ x: nx, y: ny }] : [...prev, { x: nx, y: ny }]));
      return;
    }

    if (mode === "floor") {
      setFloorPts((prev) => {
        // 4点揃ったらロック（それ以上は増やさない）
        if (prev.length >= 4) return prev;

        // 1〜4点目は追加
        return [...prev, { x: nx, y: ny }];
      });
      return;
    }

    if (mode === "measure") {
      // 2点そろったらロック（誤クリック無効）
      if (isLocked) return;

      setFloorMeasurePts((prev) => {
        const next =
          prev.length >= 2
            ? [{ x: nx, y: ny }]           // 3点目以降は「やり直し1点目」にする設計
            : [...prev, { x: nx, y: ny }]; // 1〜2点目は追加

        if (next.length === 2) setIsLocked(true); // 2点揃ったらロック
        return next;
      });

      return;
    }
  }
  
  async function handleAnalyzeImage() {
    if (!imageFile) {
      setError("ファイル未選択");
      return;
    }

    setLoading(true);
    setAnalyzeStatus("running");
    setError("");

    try {
      const url = joinUrl(API_BASE, ANALYZE_PATH);

      const fd = new FormData();
      fd.append("image", imageFile, imageFile.name || "image.jpg");

      const res = await fetch(url, { method: "POST", body: fd });

      const text = await res.text();
      let json = {};
      try {
        json = JSON.parse(text);
      } catch {
        json = { raw: text };
      }

      setLastResponse(json);

      if (!res.ok) {
        throw new Error(json.detail || json.error || json.message || text || `HTTP ${res.status}`);
      }

      const picked =
        json.image_url ||
        json.url ||
        json.path ||
        json.result?.image_url ||
        json.result?.path ||
        json.data?.image_url ||
        json.data?.path;

      if (!picked) throw new Error("解析レスポンスに image_url がありません");

      const resultUrl = /^https?:\/\//.test(picked) ? picked : joinUrl(API_BASE, picked);
      setImageResultUrl(resultUrl);

      setAnalyzeStatus("success");
    } catch (e) {
      setAnalyzeStatus("error");
      setError(String(e?.message || e));
    } finally {
      setLoading(false);
    }
  }

  const fmt = (v, d = 2) => {
    if (v === null || v === undefined || v === "") return "--";
    const n = Number(v);
    if (!Number.isFinite(n)) return "--";
    return n.toFixed(d);
  };

  // ==== 床(4点)の幅/高さ計算（return の直前に置く） ====  // ==== 床(4点)の幅/高さ計算（return の直前に置く） ====
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  // cmPerPx を数値として安全に扱う（文字列でもOK）
  const cmPerPxNum = Number(cmPerPx);

  // floorPts は [左上, 右上, 右下, 左下] の順で4点
  // 4点のクリック順がバラバラでも [左上, 右上, 右下, 左下] に正規化する
  const normalizeQuad = (pts) => {
    if (!Array.isArray(pts) || pts.length !== 4) return null;

    const sum = pts.map((p) => p.x + p.y);
    const diff = pts.map((p) => p.x - p.y);

    const tl = pts[sum.indexOf(Math.min(...sum))];   // x+y 最小
    const br = pts[sum.indexOf(Math.max(...sum))];   // x+y 最大
    const tr = pts[diff.indexOf(Math.max(...diff))]; // x-y 最大
    const bl = pts[diff.indexOf(Math.min(...diff))]; // x-y 最小

    return [tl, tr, br, bl];
  };

  const orderedFloor = normalizeQuad(floorPts);

  const floorWpx =
    orderedFloor
      ? (dist(orderedFloor[0], orderedFloor[1]) + dist(orderedFloor[3], orderedFloor[2])) / 2
      : null;

  const floorHpx =
    orderedFloor
      ? (dist(orderedFloor[0], orderedFloor[3]) + dist(orderedFloor[1], orderedFloor[2])) / 2
      : null;


  const floorWcm =
    floorWpx != null && Number.isFinite(cmPerPxNum) ? floorWpx * cmPerPxNum : null;

  const floorHcm =
    floorHpx != null && Number.isFinite(cmPerPxNum) ? floorHpx * cmPerPxNum : null;
    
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
          <input
            type="radio"
            name="mode"
            value="calib"
            checked={mode === "calib"}
            onChange={() => {
              resetPoints();      // ← これを先に
              setMode("measure"); // etc
              setIsLocked(false);
            }}
          />
          キャリブレーション
        </label>

        <label style={{ marginRight: 12 }}>
          <input
            type="radio"
            name="mode"
            value="measure"
            checked={mode === "measure"}
            onChange={() => {
              setMode("measure");
              setIsLocked(false);
            }}
          />
          測定
        </label>

        <label style={{ marginRight: 12 }}>
          <input
            type="radio"
            name="mode"
            value="a4w"
            checked={mode === "a4w"}
            onChange={() => {
              setMode("a4w");
              setIsLocked(false);
            }}
          />
          A4幅(21cm)
        </label>

        <label style={{ marginRight: 12 }}>
          <input
            type="radio"
            name="mode"
            value="a4h"
            checked={mode === "a4h"}
            onChange={() => {
              setMode("a4h");
              setIsLocked(false);
            }}
          />
          A4高(29.7cm)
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
        {/* --- Mode selector --- */}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
          {[
            { key: "calib", label: "キャリブレーション" },
            { key: "measure", label: "測定" },
            { key: "floor", label: "床(4点)" },
            { key: "a4w", label: "A4 幅" },
            { key: "a4h", label: "A4 高さ" },
          ].map((m) => (
            <button
              key={m.key}
              onClick={() => setMode(m.key)}
              style={{
                padding: "6px 10px",
                border: "1px solid #666",
                borderRadius: 6,
                background: mode === m.key ? "#333" : "#111",
                color: "#fff",
                cursor: "pointer",
              }}
            >
              {m.label}
            </button>
          ))}
        </div>

        {(originalUrl || imageResultUrl) && (
          <div style={{ position: "relative", display: "inline-block" }}>
            {/* 赤点表示 */}
            <div style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
              {activePts.map((p, i) => {
                const img = imageRef.current;
                if (!img) return null;

                const rect = img.getBoundingClientRect();
                const leftPx = (p.x / img.naturalWidth) * rect.width;
                const topPx = (p.y / img.naturalHeight) * rect.height;

                return (
                  <div
                    key={i}
                    style={{
                      position: "absolute",
                      left: leftPx - 10,
                      top: topPx - 10,
                      width: 20,
                      height: 20,
                      borderRadius: "50%",
                      background: "red",
                      color: "white",
                      fontSize: 12,
                      fontWeight: "bold",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      boxSizing: "border-box",
                    }}
                  >
                    {i + 1}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* 計測結果 */}
      <div style={{ marginTop: 10 }}>
        <div>クリック点: {activePts.length}/{maxPts}</div>

        {mode === "measure" && isLocked && (
          <div style={{ color: "orange", fontWeight: "bold" }}>
            ロック中（リセットで取り直し）
          </div>
        )}

        <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
          <button onClick={resetActivePoints}>このモードだけリセット</button>
          <button onClick={resetMeasure}>測定だけリセット</button>
          <button onClick={resetAll}>全リセット</button>
          <button onClick={clearResultOnly}>結果画像だけ消す</button>
        </div>



        <div>px距離: {pixelDistance ? fmt(pixelDistance, 1) : "--"}</div>
        <div>cm/px: {cmPerPx ? fmt(cmPerPx, 6) : "--"}</div>

        <div style={{ marginTop: 6 }}>
          幅(cm): {mode === "floor" ? (floorWcm != null ? fmt(floorWcm, 2) : "--") : (widthCm ? fmt(widthCm, 2) : "--")}
          {"  "} / 高さ(cm): {mode === "floor" ? (floorHcm != null ? fmt(floorHcm, 2) : "--") : (heightCm ? fmt(heightCm, 2) : "--")}
        </div>

        {mode === "measure" && (
          <div style={{ marginTop: 6 }}>
            測定距離(cm): {measuredDistanceCm ? fmt(measuredDistanceCm, 2) : "--"}
          </div>
        )}
      </div>
      {/* 元画像（クリック対象） */}
      {originalUrl && (
        <div style={{ position: "relative", display: "inline-block", marginTop: 16 }}>
          {/* 赤丸+番号（クリックを邪魔しない） */}
          <div style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
            {activePts.map((p, i) => {
              const img = imageRef.current;
              if (!img) return null;

              const rect = img.getBoundingClientRect();
              const leftPx = (p.x / img.naturalWidth) * rect.width;
              const topPx = (p.y / img.naturalHeight) * rect.height;

              return (
                <div
                  key={i}
                  style={{
                    position: "absolute",
                    left: leftPx - 10,
                    top: topPx - 10,
                    width: 20,
                    height: 20,
                    borderRadius: "50%",
                    background: "red",
                    color: "white",
                    fontSize: 12,
                    fontWeight: "bold",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    boxSizing: "border-box",
                  }}
                >
                  {i + 1}
                </div>
              );
            })}
          </div>

          {/* ここがクリック対象のimg（元画像） */}
          <img
            ref={imageRef}
            src={originalUrl}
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
      {mode === "floor" && (
        <div style={{ marginTop: 10 }}>
          <div style={{ fontWeight: "bold", marginBottom: 6 }}>
            床点クリック（ホモグラフィ）
          </div>
          <button onClick={resetFloor} style={{ marginBottom: 8 }}>
            床クリックをリセット
          </button>
          <div style={{ fontSize: 12, opacity: 0.8 }}>
            左上→右上→右下→左下 の順で4点
          </div>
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
