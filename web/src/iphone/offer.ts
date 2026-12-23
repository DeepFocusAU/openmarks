/** Hands a file to iOS, which offers to open it in another app, save it or send it. */
export async function offerFile(file: File) {
  const share = async () => {
    if (navigator.canShare?.({ files: [file] })) return navigator.share({ files: [file] });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(file);
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  };
  try {
    await share();
  } catch (e) {
    if ((e as Error).name === "AbortError") return; // closed without choosing
    if ((e as Error).name !== "NotAllowedError") throw e;
    // iOS only shares straight after a tap, and a big export takes longer than it allows.
    await askToTap(file.name, share);
  }
}
const askToTap = (name: string, share: () => Promise<void>) => new Promise<void>((done) => {
  const dialog = document.createElement("dialog"), body = document.createElement("div"), text = document.createElement("p"), row = document.createElement("div");
  dialog.setAttribute("aria-label", "File ready");
  body.className = "dialog-body form";
  row.className = "row";
  text.textContent = `${name} is ready.`;
  const button = (label: string, look: string, act: () => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = look;
    b.textContent = label;
    b.onclick = act;
    row.append(b);
  };
  button("Open or share", "btn primary", () => { share().then(() => dialog.close(), (e: Error) => { if (e.name === "AbortError") dialog.close(); else text.textContent = `${name} couldn't be shared. Try again.`; }); });
  button("Cancel", "btn", () => dialog.close());
  body.append(text, row);
  dialog.append(body);
  dialog.onclose = () => { dialog.remove(); done(); };
  document.body.append(dialog);
  dialog.showModal();
});
