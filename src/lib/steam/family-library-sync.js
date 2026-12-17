import { PLAYED_ELSEWHERE_REASON } from "./family-library-sync-api.js";

export function createFamilyLibrarySync({ readFamilyGames, readStoreState, createIgnoreWriter }) {
  async function readEligibleGames() {
    const [games, store] = await Promise.all([readFamilyGames(), readStoreState()]);
    const excluded = new Set([...store.own, ...store.wish, ...store.ignored.keys()]);
    return games.filter(({ appId }) => !excluded.has(appId));
  }

  async function sync(selectedGames, onProgress) {
    const eligible = new Set((await readEligibleGames()).map(({ appId }) => appId));
    const pending = selectedGames.filter(({ appId }) => eligible.has(appId));
    const skipped = selectedGames.length - pending.length;
    const result = { skipped, confirmed: 0, failures: [], unverified: 0, verificationError: "" };
    if (!pending.length) return result;

    const ignore = createIgnoreWriter();
    const attempts = [];
    onProgress({ processed: skipped });
    for (const game of pending) {
      let writeError;
      try {
        await ignore(game.appId);
      } catch (error) {
        console.error(`[Steam Family Library Sync] Ignore request failed for AppID ${game.appId}`, error);
        writeError = error.message;
      }
      attempts.push({ game, writeError });
      onProgress({ processed: skipped + attempts.length });
    }

    onProgress({ verifying: true });
    let ignored;
    try {
      ({ ignored } = await readStoreState());
    } catch (error) {
      console.error("[Steam Family Library Sync] Ignore verification failed", error);
      result.verificationError = error.message;
      result.unverified = attempts.length;
      result.failures = attempts.filter(({ writeError }) => writeError).map(({ game, writeError }) => ({ game, message: writeError }));
      return result;
    }

    for (const { game, writeError } of attempts) {
      if (ignored.get(game.appId) === PLAYED_ELSEWHERE_REASON) {
        result.confirmed += 1;
      } else {
        result.failures.push({ game, message: writeError ?? "Steam 未读回「已在其他平台游玩」" });
      }
    }
    return result;
  }

  return { preview: readEligibleGames, sync };
}
