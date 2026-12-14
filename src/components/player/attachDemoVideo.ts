export function attachDemoVideo(
  video: HTMLVideoElement,
  title: string,
  setCurrentTime: React.Dispatch<React.SetStateAction<number>>,
) {
  const offCanvas = document.createElement("canvas");
  offCanvas.width = 1280;
  offCanvas.height = 720;
  const ctx = offCanvas.getContext("2d");
  let animFrame = 0;
  const startTs = performance.now();

  const meteors = Array.from({ length: 14 }, (_, i) => ({
    x: (i * 173) % 1280,
    y: (i * 97) % 520,
    speed: 3 + (i % 4) * 1.4,
    len: 70 + (i % 3) * 45,
  }));

  const drawDemoFrame = (now: number) => {
    if (ctx) {
      const t = (now - startTs) / 1000;
      const grad = ctx.createLinearGradient(0, 0, 0, 720);
      grad.addColorStop(0, "#090d1c");
      grad.addColorStop(0.55, "#162044");
      grad.addColorStop(1, "#232949");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 1280, 720);

      // Crescent Moon
      ctx.fillStyle = "rgba(246, 211, 134, 0.92)";
      ctx.beginPath();
      ctx.arc(980, 175, 64, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#111936";
      ctx.beginPath();
      ctx.arc(1004, 158, 56, 0, Math.PI * 2);
      ctx.fill();

      // Shooting meteors
      ctx.strokeStyle = "rgba(186, 230, 253, 0.72)";
      ctx.lineWidth = 2.2;
      for (const m of meteors) {
        const mx = (m.x + t * m.speed * 60) % 1400;
        const my = (m.y + t * m.speed * 28) % 680;
        ctx.beginPath();
        ctx.moveTo(mx, my);
        ctx.lineTo(mx - m.len, my - m.len * 0.46);
        ctx.stroke();
      }

      ctx.fillStyle = "rgba(255,255,255,0.88)";
      ctx.font = "bold 28px 'Segoe UI', 'Microsoft YaHei', sans-serif";
      ctx.fillText(`Tsukimi 演示播放 · ${title}`, 64, 620);
      ctx.fillStyle = "rgba(199,210,254,0.75)";
      ctx.font = "18px 'Segoe UI', 'Microsoft YaHei', sans-serif";
      ctx.fillText(
        "内置播放器 + 60fps Canvas 弹幕引擎实时预览（连接真实 Emby / Jellyfin 后直连原盘或 HLS 串流）",
        64,
        656
      );
    }
    animFrame = requestAnimationFrame(drawDemoFrame);
  };
  animFrame = requestAnimationFrame(drawDemoFrame);

  const stream = offCanvas.captureStream(30);
  if (stream) {
    video.srcObject = stream;
    video.play().catch(() => {});
  }
  setCurrentTime(0);

  const demoTimer = setInterval(() => {
    if (video.paused) return;
    setCurrentTime((prev) => (prev >= 18 ? 0 : prev + 0.25));
  }, 250);

  return () => {
    cancelAnimationFrame(animFrame);
    clearInterval(demoTimer);
    stream.getTracks().forEach((track) => track.stop());
    video.srcObject = null;
  };
}
