import { useState } from "react";
import { callVideoAnalyze } from "../api/videoAnalyze";

export default function VideoAnalyzePanel() {
  const [result, setResult] = useState(null);

  const handleClick = async () => {
    const data = await callVideoAnalyze();
    setResult(data);
  };

  return (
    <div>
      <button onClick={handleClick}>解析する</button>
      {result && <pre>{JSON.stringify(result, null, 2)}</pre>}
    </div>
  );
}
