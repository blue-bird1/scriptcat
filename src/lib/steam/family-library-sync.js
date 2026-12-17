import { PLAYED_ELSEWHERE_REASON } from "./family-library-sync-api.js";

export function createFamilyLibrarySync({ readFamilyGames, readStoreState, readStoreVisibility, createIgnoreWriter }) {
  async function readEligibleGames() {
    const [games, store] = await Promise.all([readFamilyGames(), readStoreState()]);
    const excluded = new Set([...store.own, ...store.wish, ...store.ignored.keys()]);
    return games.filter(({ appId }) => !excluded.has(appId));
  }

  async function classifyGames(games) {
    const groups = { visible: [], countryRestricted: [], hidden: [], unknown: [] };
    if (!games.length) return groups;
    const statuses = await readStoreVisibility(games.map(({ appId }) => appId));
    for (const game of games) {
      const { group, message } = statuses.get(game.appId);
      groups[group].push(message ? { ...game, message } : game);
    }
    return groups;
  }

  async function preview() {
    return classifyGames(await readEligibleGames());
  }

  async function sync(selectedGames, onProgress) {
    const eligible = new Set((await readEligibleGames()).map(({ appId }) => appId));
    const selectedEligible = selectedGames.filter(({ appId }) => eligible.has(appId));
    const skipped = selectedGames.length - selectedEligible.length;
    const { visible: pending, ...withheld } = await classifyGames(selectedEligible);
    const notAttempted = selectedGames.length - pending.length;
    const result = { skipped, withheld, confirmed: 0, failures: [], unverified: 0, verificationError: "" };
    const confirmedAppIds = [];
    const unexpectedReadbacks = [];
    const unconfirmedAppIds = [];

    function complete(error) {
      const event = "[Steam Family Library Sync] Batch completed";
      const details = {
        timestamp: new Date().toISOString(),
        confirmedAppIds,
        unexpectedReadbacks,
        unconfirmedAppIds,
        skipped,
        countryRestrictedAppIds: withheld.countryRestricted.map(({ appId }) => appId),
        hiddenAppIds: withheld.hidden.map(({ appId }) => appId),
        unknownVisibility: withheld.unknown.map(({ appId, message }) => ({ appId, message })),
      };
      if (error) console.error(event, details, error);
      else if (unexpectedReadbacks.length || withheld.unknown.length) console.warn(event, details);
      else console.info(event, details);
      return result;
    }

    if (!pending.length) return complete();

    const ignore = createIgnoreWriter();
    const attempts = [];
    onProgress({ processed: notAttempted });
    for (const game of pending) {
      let writeError;
      try {
        await ignore(game.appId);
      } catch (error) {
        console.error(`[Steam Family Library Sync] Ignore request failed for AppID ${game.appId}`, error);
        writeError = error.message;
      }
      attempts.push({ game, writeError });
      onProgress({ processed: notAttempted + attempts.length });
    }

    onProgress({ verifying: true });
    let ignored;
    try {
      ({ ignored } = await readStoreState());
    } catch (error) {
      result.verificationError = error.message;
      result.unverified = attempts.length;
      result.failures = attempts.filter(({ writeError }) => writeError).map(({ game, writeError }) => ({ game, message: writeError }));
      for (const { game } of attempts) unconfirmedAppIds.push(game.appId);
      return complete(error);
    }

    for (const { game, writeError } of attempts) {
      const actualReason = ignored.get(game.appId) ?? null;
      if (actualReason === PLAYED_ELSEWHERE_REASON) {
        confirmedAppIds.push(game.appId);
      } else {
        unexpectedReadbacks.push({ appId: game.appId, actualReason });
        result.failures.push({ game, message: writeError ?? "Steam 未读回「已在其他平台游玩」" });
      }
    }
    result.confirmed = confirmedAppIds.length;
    return complete();
  }

  return { preview, sync };
}
