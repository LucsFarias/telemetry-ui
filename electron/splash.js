const version = new URLSearchParams(location.search).get("version");
if (version) document.getElementById("version").textContent = `v${version}`;

window.desktop.onSplashProgress(({ percent, text }) => {
  document.getElementById("fill").style.width = `${Math.max(0, Math.min(100, percent))}%`;
  if (text) document.getElementById("text").textContent = text;
});
