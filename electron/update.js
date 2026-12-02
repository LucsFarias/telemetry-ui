const $ = (id) => document.getElementById(id);

const escape = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function inline(s) {
  return escape(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>');
}

/** Just enough Markdown for release notes: headings, lists, paragraphs, bold, code, links. */
function markdownToHtml(md) {
  const out = [];
  let list = false;
  for (const raw of md.split(/\r?\n/)) {
    const line = raw.trim();
    const item = line.match(/^[-*]\s+(.*)$/);
    if (!item && list) { out.push("</ul>"); list = false; }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) out.push(`<h3>${inline(heading[2])}</h3>`);
    else if (item) {
      if (!list) { out.push("<ul>"); list = true; }
      out.push(`<li>${inline(item[1])}</li>`);
    } else if (line) out.push(`<p>${inline(line)}</p>`);
  }
  if (list) out.push("</ul>");
  return out.join("");
}

// GitHub Releases hand the notes over as HTML; a latest.yml feed, as Markdown.
const notesToHtml = (notes) => (/<\/?[a-z][^>]*>/i.test(notes) ? notes : markdownToHtml(notes));

window.desktop.onUpdateInfo(({ current, version, date, notes }) => {
  const when = date ? ` · publicada em ${new Date(date).toLocaleDateString("pt-BR")}` : "";
  $("sub").textContent = `Versão ${version} (você tem a ${current})${when}`;
  if (notes && notes.trim()) $("notes").innerHTML = notesToHtml(notes);
});

$("install").addEventListener("click", () => {
  $("install").disabled = true;
  $("later").disabled = true;
  $("install").textContent = "Baixando…";
  $("error").style.display = "none";
  $("bar").style.display = "block";
  window.desktop.installUpdate();
});

$("later").addEventListener("click", () => window.desktop.later());

window.desktop.onUpdateProgress((percent) => {
  $("fill").style.width = `${percent}%`;
  if (percent >= 100) $("install").textContent = "Instalando…";
});

window.desktop.onUpdateError((message) => {
  $("error").textContent = `Falha ao atualizar: ${message}`;
  $("error").style.display = "block";
  $("bar").style.display = "none";
  $("install").disabled = false;
  $("later").disabled = false;
  $("install").textContent = "Tentar de novo";
});
