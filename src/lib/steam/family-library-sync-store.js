import { createIgnoreWriter, readFamilyGames, readStoreState, readStoreVisibility } from "./family-library-sync-api.js";
import { createFamilyLibrarySyncDialog } from "./family-library-sync-dialog.js";
import { createFamilyLibrarySync } from "./family-library-sync.js";

export function startFamilyLibrarySync() {
  const id = "scriptcat-steam-family-library-sync";
  if (document.getElementById(id)) return;

  const button = document.createElement("button");
  button.id = id;
  button.type = "button";
  button.textContent = "同步家庭库";
  button.style.cssText = "position:fixed;right:1rem;bottom:1rem;z-index:1000;background:#1a4467;color:#fff;border:1px solid #65a7d6;border-radius:4px;padding:.5rem .75rem;cursor:pointer;font:1rem/1.5 system-ui";
  const workflow = createFamilyLibrarySync({ readFamilyGames, readStoreState, readStoreVisibility, createIgnoreWriter });
  let open;
  button.addEventListener("click", () => {
    open ??= createFamilyLibrarySyncDialog(workflow);
    open();
  });
  document.body.append(button);
}
