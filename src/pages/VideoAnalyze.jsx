import React, { useState } from "react";
import { analyzeImage } from "../api/videoAnalyze";

export default function VideoAnalyze() {
  const [depthImg, setDepthImg] = useState(null);
  const [loading, setLoading] = useState(false);

  const handleFile = async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    if (!file.type.startsWith("image")) {
      alert("画像ファイルのみ対応");
      return;
    }

    setLoading(true);
    setDepthImg(null);

    try {
      const data = await analyzeImage(file);

      setDepthImg(`data:image/png;base64,${data.depth_image}`);
    } catch (err) {
      console.error(err);
      alert("解析失敗（Console を確認）");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ padding: 24 }}>
      <h2>MiDaS 深度推定</h2>

      <input
        type="file"
        accept="image/*"
        onChange={handleFile}
      />

      {loading && <p>推論中...</p>}

      {depthImg && (
        <div>
          <h3>Depth Result</h3>
          <img
            src={depthImg}
            alt="depth"
            style={{ maxWidth: "100%", marginTop: 16 }}
          />
        </div>
      )}
    </div>
  );
}
