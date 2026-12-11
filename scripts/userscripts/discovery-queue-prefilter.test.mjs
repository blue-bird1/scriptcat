import assert from "node:assert/strict";
import test from "node:test";

import {
  decodeDiscoveryQueueAppIds,
  isDiscoveryQueueRebuildRequest,
  startDiscoveryQueuePrefilter,
} from "../../src/lib/steam/discovery-queue-prefilter.js";
import { createDiscoveryQueueStoreItemReader } from "../../src/lib/steam/discovery-queue-store-items.js";
import { createDiscoveryQueueTagCatalog } from "../../src/lib/steam/discovery-queue-tags.js";

// Wire fixtures encoded from Steam's current IStoreService protobuf schema.
const REBUILD_STANDARD_QUEUE = "CAAYAQ=="; // queue_type = 0, rebuild_queue = true
const REBUILD_DEFAULT_QUEUE = "GAE="; // queue_type omitted at its protobuf default, rebuild_queue = true
const REBUILD_PREVIEW_QUEUE = "CAAYAA=="; // queue_type = 0, rebuild_queue = false
const REBUILD_OTHER_QUEUE = "CAEYARgB"; // queue_type = 1, rebuild_queue = true

test("only Steam's standard rebuild queue protobuf request is eligible", () => {
  assert.equal(isDiscoveryQueueRebuildRequest(REBUILD_STANDARD_QUEUE), true);
  assert.equal(isDiscoveryQueueRebuildRequest(REBUILD_DEFAULT_QUEUE), true);
  assert.equal(isDiscoveryQueueRebuildRequest(REBUILD_PREVIEW_QUEUE), false);
  assert.equal(isDiscoveryQueueRebuildRequest(REBUILD_OTHER_QUEUE), false);
});

test("discovery queue response appids decode from packed and unpacked protobuf fields", () => {
  const packed = Uint8Array.from([0x0a, 0x04, 0x01, 0x02, 0xe0, 0x03]);
  const unpacked = Uint8Array.from([0x08, 0x01, 0x08, 0x02, 0x08, 0xe0, 0x03]);
  assert.deepEqual(decodeDiscoveryQueueAppIds(packed), [1, 2, 480]);
  assert.deepEqual(decodeDiscoveryQueueAppIds(unpacked), [1, 2, 480]);
});

test("unknown protobuf fields are skipped without changing queue appids", () => {
  const requestWithUnknownField = "CAAYAUoDdW5r"; // adds field 9 = "unk"
  const responseWithUnknownField = Uint8Array.from([
    0x12, 0x03, 0x75, 0x6e, 0x6b, // unknown field 2 = "unk"
    0x0a, 0x02, 0x80, 0x01, // packed appid 128
  ]);
  assert.equal(isDiscoveryQueueRebuildRequest(requestWithUnknownField), true);
  assert.deepEqual(decodeDiscoveryQueueAppIds(responseWithUnknownField), [128]);
});

test("supported languages are supplemented once for the whole queue batch", async () => {
  const originalWindow = globalThis.window;
  const calls = [];
  const items = new Map([42, 43].map((appId) => [appId, {
    BContainDataRequest() {
      return false;
    },
    GetAllLanguagesWithSomeSupport() {
      return [10];
    },
    GetID() {
      return appId;
    },
  }]));
  globalThis.window = {
    StoreItemCache: {
      GetApp(appId) {
        return items.get(appId);
      },
      async QueueAppRequest(appId, request) {
        calls.push(["single", appId, request]);
      },
      async QueueMultipleAppRequests(appIds, request) {
        calls.push(["batch", [...appIds], request]);
      },
    },
  };
  const reader = createDiscoveryQueueStoreItemReader();
  try {
    await reader.prepareBatch([42, 43], [10]);
    await reader.get("42", { requiredLanguages: [10] });
    await reader.get("43", { requiredLanguages: [10] });
    assert.deepEqual(calls, [[
      "batch",
      [42, 43],
      { include_supported_languages: true },
    ]]);
  } finally {
    reader.stop();
    globalThis.window = originalWindow;
  }
});

test("Steam's persisted tag catalog resolves names without tag requests", async () => {
  const originalGlobals = {
    document: globalThis.document,
    fetch: globalThis.fetch,
    localStorage: globalThis.localStorage,
    window: globalThis.window,
  };
  globalThis.document = {
    documentElement: { lang: "zh-CN" },
    querySelector() {
      return {
        dataset: { config: JSON.stringify({ LANGUAGE: "schinese" }) },
      };
    },
  };
  globalThis.localStorage = {
    getItem(key) {
      assert.equal(key, "LocalizedTagNames2_schinese");
      return JSON.stringify({
        tags: [
          { tagid: 1, name: "动作" },
          { tagid: 2, name: "独立" },
        ],
        version_hash: "fixture",
      });
    },
  };
  globalThis.window = {};
  globalThis.fetch = async () => {
    assert.fail("cached tag catalog must not issue a request");
  };
  const catalog = createDiscoveryQueueTagCatalog();
  try {
    assert.deepEqual(await catalog.getNames([2, 1]), ["独立", "动作"]);
  } finally {
    catalog.clear();
    globalThis.document = originalGlobals.document;
    globalThis.fetch = originalGlobals.fetch;
    globalThis.localStorage = originalGlobals.localStorage;
    globalThis.window = originalGlobals.window;
  }
});

test("missing tag catalog uses Steam's CORS origin parameter and persists once", async () => {
  const originalGlobals = {
    document: globalThis.document,
    fetch: globalThis.fetch,
    localStorage: globalThis.localStorage,
    location: globalThis.location,
    window: globalThis.window,
  };
  let stored;
  globalThis.document = {
    documentElement: { lang: "zh-CN" },
    querySelector() {
      return {
        dataset: { config: JSON.stringify({ LANGUAGE: "schinese" }) },
      };
    },
  };
  globalThis.localStorage = {
    getItem() {
      return null;
    },
    setItem(key, value) {
      stored = { key, value: JSON.parse(value) };
    },
  };
  globalThis.location = { origin: "https://store.steampowered.com" };
  globalThis.window = {};
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    assert.equal(url.searchParams.get("language"), "schinese");
    assert.equal(
      url.searchParams.get("origin"),
      "https://store.steampowered.com",
    );
    return Response.json({
      response: {
        tags: [{ tagid: 1, name: "动作" }],
        version_hash: "fixture",
      },
    });
  };
  const catalog = createDiscoveryQueueTagCatalog();
  try {
    assert.deepEqual(await catalog.getNames([1]), ["动作"]);
    assert.deepEqual(stored, {
      key: "LocalizedTagNames2_schinese",
      value: {
        tags: [{ tagid: 1, name: "动作" }],
        version_hash: "fixture",
      },
    });
  } finally {
    catalog.clear();
    globalThis.document = originalGlobals.document;
    globalThis.fetch = originalGlobals.fetch;
    globalThis.localStorage = originalGlobals.localStorage;
    globalThis.location = originalGlobals.location;
    globalThis.window = originalGlobals.window;
  }
});

// Steam keeps the queue query parameters stable while the protobuf payload can
// differ per query. Each round below carries its own payload, so a next-batch
// request can only reuse the template of the round it came from.
const QUEUE_REQUEST_PROTOBUF = "EgJDTjAB"; // country_code = "CN", unknown field 6 = 1
const QUEUE_REBUILD_PROTOBUF = "EgJDTjABGAE="; // the same fields with rebuild_queue = true
const QUEUE_PREVIEW_PROTOBUF = "EgJVUw=="; // country_code = "US"
const QUEUE_LATER_PROTOBUF = "EgJDTjAC"; // country_code = "CN", unknown field 6 = 2
const QUEUE_LATER_REBUILD_PROTOBUF = "EgJDTjACGAE=";
const QUEUE_ORIGIN = "https://store.steampowered.com";
// Steam serves the queue from a CORS API host and from its own storefront
// route. The storefront route takes a relative path and same-origin credentials.
const QUEUE_TRANSPORTS = {
  api: {
    credentials: undefined,
    createUrl(protobuf) {
      const url = new URL("https://api.steampowered.com/IStoreService/GetDiscoveryQueue/v1/");
      url.searchParams.set("input_protobuf_encoded", protobuf);
      url.searchParams.set("access_token", "token");
      url.searchParams.set("origin", QUEUE_ORIGIN);
      return url.href;
    },
    init: undefined,
    params: { access_token: "token", origin: QUEUE_ORIGIN },
    pathname: "/IStoreService/GetDiscoveryQueue/v1/",
  },
  store: {
    credentials: "same-origin",
    createUrl(protobuf) {
      const url = new URL("/um/Store/GetDiscoveryQueue/", QUEUE_ORIGIN);
      url.searchParams.set("input_protobuf_encoded", protobuf);
      return `${url.pathname}${url.search}`;
    },
    init: { credentials: "same-origin" },
    params: {},
    pathname: "/um/Store/GetDiscoveryQueue/",
  },
};
const DISCOVERY_QUEUE_DATA_REQUEST = {
  include_assets: true,
  include_trailers: true,
  include_basic_info: true,
  include_tag_count: 20,
  include_release: true,
  include_platforms: true,
  include_screenshots: true,
  include_reviews: true,
};

function encodeQueueResponse(appIds, extraFields = []) {
  const payload = appIds.flatMap((appId) => {
    const bytes = [];
    let remaining = appId;
    do {
      const byte = remaining % 128;
      remaining = Math.floor(remaining / 128);
      bytes.push(byte | (remaining > 0 ? 0x80 : 0));
    } while (remaining > 0);
    return bytes;
  });
  return Uint8Array.from([
    0x0a,
    payload.length,
    ...payload,
    ...extraFields,
  ]);
}

function createOctetStreamResponse(body) {
  return new Response(body, {
    headers: {
      "content-length": String(body.length),
      "content-type": "application/octet-stream",
    },
  });
}

function createDeferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

// Drives one prefilter session through the calls Steam makes, in order:
// queue fetches, then QueueMultipleAppRequests with a fresh copy of the cached
// AppID list, plus dialog mount/unmount. Every delivery must end up as `expect`.
async function runPrefilterSession({
  dialogPresent = true,
  ignoreResponses = new Map(),
  matchingAppIds = [],
  queueBodies = [],
  steps,
  successfulIgnores = [],
  transport = QUEUE_TRANSPORTS.api,
}) {
  const calls = [];
  const delivered = [];
  const fetches = [];
  const queueRequests = [];
  const fixtures = queueBodies.map(createOctetStreamResponse);
  const responses = [...fixtures];
  const originalGlobals = {
    document: globalThis.document,
    HTMLElement: globalThis.HTMLElement,
    location: globalThis.location,
    localStorage: globalThis.localStorage,
    window: globalThis.window,
  };
  globalThis.HTMLElement = class HTMLElement {};
  const matched = new Set(matchingAppIds);
  const modal = {
    dialog: new globalThis.HTMLElement(),
    mounted: dialogPresent,
  };

  const fixtureFetch = async (input, init) => {
    const requestUrl = new URL(String(input), QUEUE_ORIGIN);
    if (requestUrl.pathname === transport.pathname) {
      const encoded = requestUrl.searchParams.get("input_protobuf_encoded");
      assert.deepEqual(
        Object.fromEntries(requestUrl.searchParams),
        { input_protobuf_encoded: encoded, ...transport.params },
      );
      assert.equal(init?.credentials, transport.credentials);
      queueRequests.push({
        credentials: init?.credentials,
        encoded,
        pathname: requestUrl.pathname,
      });
      calls.push(["queue", encoded]);
      const response = responses.shift();
      assert.ok(response, `unexpected queue request ${input}`);
      return response;
    }
    const url = String(input);
    assert.equal(url, "/recommended/ignorerecommendation");
    assert.equal(init?.method, "POST");
    assert.equal(init.body.get("sessionid"), "session");
    assert.equal(init.body.get("snr"), "1_4_4_");
    assert.equal(init.body.get("ignore_reason"), "0");
    const appId = Number(init.body.get("appid"));
    calls.push(["ignore", appId]);
    if (ignoreResponses.has(appId)) {
      return await ignoreResponses.get(appId);
    }
    return Response.json({ success: successfulIgnores.includes(appId) ? 1 : 2 });
  };
  globalThis.document = {
    querySelector(selector) {
      if (selector.startsWith("#application_config")) {
        return { dataset: { config: JSON.stringify({ SNR: "1_4_4_" }) } };
      }
      if (selector.startsWith('[role="dialog"]')) {
        return modal.mounted ? modal.dialog : null;
      }
      return null;
    },
  };
  globalThis.location = { href: "https://store.steampowered.com/" };
  globalThis.localStorage = {
    getItem() {
      return JSON.stringify({
        version: 1,
        enabled: true,
        ignoreFree: true,
        requiredLanguages: { enabled: true, value: [6, 7] },
      });
    },
  };
  globalThis.window = {
    StoreItemCache: {
      async QueueMultipleAppRequests(appIds) {
        calls.push(["store-items", [...appIds]]);
        return 1;
      },
    },
    fetch: fixtureFetch,
    g_sessionID: "session",
  };

  const stop = startDiscoveryQueuePrefilter({
    async getStoreItem(appId) {
      const numericAppId = Number(appId);
      return {
        appId: numericAppId,
        success: 1,
        isFree: matched.has(numericAppId),
      };
    },
    async prepareStoreItems(appIds, requiredLanguages) {
      calls.push(["prepare", [...appIds], [...requiredLanguages]]);
    },
  });
  try {
    for (const step of steps) {
      if (step.closeDialog) {
        modal.mounted = false;
        continue;
      }
      if (step.openDialog) {
        modal.dialog = new globalThis.HTMLElement();
        modal.mounted = true;
        continue;
      }
      if (step.match) {
        matched.clear();
        for (const appId of step.match) {
          matched.add(appId);
        }
        continue;
      }
      if (step.fetch) {
        const response = await globalThis.window.fetch(
          transport.createUrl(step.fetch.protobuf ?? QUEUE_REQUEST_PROTOBUF),
          transport.init,
        );
        assert.equal(response.ok, true);
        const body = new Uint8Array(await response.clone().arrayBuffer());
        assert.deepEqual(decodeDiscoveryQueueAppIds(body), step.fetch.appIds);
        fetches.push({ body, response });
        continue;
      }
      const { appIds, beforeSettles, expect } = step.deliver;
      const steamAppIds = [...appIds];
      const pending = globalThis.window.StoreItemCache.QueueMultipleAppRequests(
        steamAppIds,
        DISCOVERY_QUEUE_DATA_REQUEST,
      );
      await beforeSettles?.({ pending, steamAppIds });
      await pending;
      assert.deepEqual(steamAppIds, expect);
      delivered.push([...steamAppIds]);
    }
    return { calls, delivered, fetches, fixtures, queueRequests };
  } finally {
    stop();
    globalThis.document = originalGlobals.document;
    globalThis.HTMLElement = originalGlobals.HTMLElement;
    globalThis.location = originalGlobals.location;
    globalThis.localStorage = originalGlobals.localStorage;
    globalThis.window = originalGlobals.window;
  }
}

test("original protobuf response stays untouched while fully filtered batches rebuild", async () => {
  const initialBody = encodeQueueResponse([42]);
  const result = await runPrefilterSession({
    matchingAppIds: [42, 43],
    queueBodies: [
      initialBody,
      encodeQueueResponse([43]),
      encodeQueueResponse([44]),
    ],
    steps: [
      { fetch: { appIds: [42] } },
      { deliver: { appIds: [42], expect: [44] } },
    ],
    successfulIgnores: [42, 43],
  });
  assert.strictEqual(result.fetches[0].response, result.fixtures[0]);
  assert.deepEqual(result.fetches[0].body, initialBody);
  assert.deepEqual(result.delivered, [[44]]);
  assert.deepEqual(result.calls, [
    ["queue", QUEUE_REQUEST_PROTOBUF],
    ["store-items", [42]],
    ["prepare", [42], [6, 7]],
    ["ignore", 42],
    ["queue", QUEUE_REBUILD_PROTOBUF],
    ["store-items", [43]],
    ["prepare", [43], [6, 7]],
    ["ignore", 43],
    ["queue", QUEUE_REBUILD_PROTOBUF],
    ["store-items", [44]],
    ["prepare", [44], [6, 7]],
  ]);
});

test("rule matches are removed before delivery even when ignores fail", async () => {
  const body = Uint8Array.from([
    0x12, 0x03, 0x75, 0x6e, 0x6b,
    0x0a, 0x03, 0x2a, 0x2b, 0x2c,
    0x28, 0x01,
  ]);
  const result = await runPrefilterSession({
    matchingAppIds: [42, 43],
    queueBodies: [body],
    steps: [
      { fetch: { appIds: [42, 43, 44] } },
      { deliver: { appIds: [42, 43, 44], expect: [44] } },
    ],
    successfulIgnores: [42],
  });
  assert.strictEqual(result.fetches[0].response, result.fixtures[0]);
  assert.deepEqual([...result.fetches[0].body], [...body]);
  assert.deepEqual(result.delivered, [[44]]);
  assert.deepEqual(result.calls, [
    ["queue", QUEUE_REQUEST_PROTOBUF],
    ["store-items", [42, 43, 44]],
    ["prepare", [42, 43, 44], [6, 7]],
    ["ignore", 42],
    ["ignore", 43],
  ]);
});

test("retained apps are delivered without waiting for matched app ignores", async () => {
  const ignoreResponse = createDeferred();
  const result = await runPrefilterSession({
    ignoreResponses: new Map([[42, ignoreResponse.promise]]),
    matchingAppIds: [42],
    queueBodies: [encodeQueueResponse([42, 44])],
    steps: [
      { fetch: { appIds: [42, 44] } },
      {
        deliver: {
          appIds: [42, 44],
          beforeSettles: async ({ pending, steamAppIds }) => {
            let timer;
            try {
              await Promise.race([
                pending,
                new Promise((_, reject) => {
                  timer = setTimeout(
                    () => reject(new Error("retained apps stayed blocked by ignore")),
                    100,
                  );
                }),
              ]);
            } finally {
              clearTimeout(timer);
            }
            assert.deepEqual(steamAppIds, [44]);
            ignoreResponse.resolve(Response.json({ success: 1 }));
          },
          expect: [44],
        },
      },
    ],
  });

  assert.deepEqual(result.delivered, [[44]]);
  assert.deepEqual(result.calls, [
    ["queue", QUEUE_REQUEST_PROTOBUF],
    ["store-items", [42, 44]],
    ["prepare", [42, 44], [6, 7]],
    ["ignore", 42],
  ]);
});

test("queue exhaustion delivers Steam's summary sentinel instead of an empty queue", async () => {
  const result = await runPrefilterSession({
    matchingAppIds: [42],
    queueBodies: [encodeQueueResponse([42]), encodeQueueResponse([])],
    steps: [
      { fetch: { appIds: [42] } },
      { deliver: { appIds: [42], expect: [1] } },
    ],
    successfulIgnores: [42],
  });
  assert.deepEqual(result.delivered, [[1]]);
  assert.deepEqual(result.calls, [
    ["queue", QUEUE_REQUEST_PROTOBUF],
    ["store-items", [42]],
    ["prepare", [42], [6, 7]],
    ["ignore", 42],
    ["queue", QUEUE_REBUILD_PROTOBUF],
  ]);
});

test("background preview responses pass through without loading or ignoring", async () => {
  const body = encodeQueueResponse([42]);
  const result = await runPrefilterSession({
    dialogPresent: false,
    matchingAppIds: [42],
    queueBodies: [body],
    steps: [
      { fetch: { appIds: [42] } },
      { deliver: { appIds: [42], expect: [42] } },
    ],
    successfulIgnores: [42],
  });
  assert.strictEqual(result.fetches[0].response, result.fixtures[0]);
  assert.deepEqual(result.fetches[0].body, body);
  assert.deepEqual(result.delivered, [[42]]);
  assert.deepEqual(result.calls, [
    ["queue", QUEUE_REQUEST_PROTOBUF],
    ["store-items", [42]],
  ]);
});

test("Steam Continue rounds keep prefiltering the same dialog across replayed preview requests", async () => {
  for (const transport of Object.values(QUEUE_TRANSPORTS)) {
    const result = await runPrefilterSession({
      transport,
      matchingAppIds: [42, 44, 46, 47],
      queueBodies: [
        encodeQueueResponse([42, 43]),
        encodeQueueResponse([44, 45]),
        encodeQueueResponse([46, 47]),
        encodeQueueResponse([48]),
      ],
      steps: [
        // Round 1: page load request, one rule match removed, the rest shown.
        { fetch: { appIds: [42, 43], protobuf: QUEUE_REQUEST_PROTOBUF } },
        { deliver: { appIds: [42, 43], expect: [43] } },
        // Round 2: Continue only replays the active preview query, whose request
        // carries a different protobuf payload, and hands over a fresh array copy.
        { fetch: { appIds: [44, 45], protobuf: QUEUE_PREVIEW_PROTOBUF } },
        { deliver: { appIds: [44, 45], expect: [45] } },
        // Round 3: the whole batch matches, so the next batch must be built from
        // this round's request, not from round 1 or round 2.
        { fetch: { appIds: [46, 47], protobuf: QUEUE_LATER_PROTOBUF } },
        { deliver: { appIds: [46, 47], expect: [48] } },
      ],
      successfulIgnores: [42, 44, 46, 47],
    });
    assert.deepEqual(result.delivered, [[43], [45], [48]]);
    assert.deepEqual(result.queueRequests, [
      QUEUE_REQUEST_PROTOBUF,
      QUEUE_PREVIEW_PROTOBUF,
      QUEUE_LATER_PROTOBUF,
      QUEUE_LATER_REBUILD_PROTOBUF,
    ].map((encoded) => ({
      credentials: transport.credentials,
      encoded,
      pathname: transport.pathname,
    })));
    assert.deepEqual(result.calls, [
      ["queue", QUEUE_REQUEST_PROTOBUF],
      ["store-items", [42, 43]],
      ["prepare", [42, 43], [6, 7]],
      ["ignore", 42],
      ["queue", QUEUE_PREVIEW_PROTOBUF],
      ["store-items", [44, 45]],
      ["prepare", [44, 45], [6, 7]],
      ["ignore", 44],
      ["queue", QUEUE_LATER_PROTOBUF],
      ["store-items", [46, 47]],
      ["prepare", [46, 47], [6, 7]],
      ["ignore", 46],
      ["ignore", 47],
      ["queue", QUEUE_LATER_REBUILD_PROTOBUF],
      ["store-items", [48]],
      ["prepare", [48], [6, 7]],
    ]);
  }
});

test("reopened dialog reuses Steam's cached AppIDs and the remembered queue template", async () => {
  const result = await runPrefilterSession({
    matchingAppIds: [42],
    queueBodies: [
      encodeQueueResponse([42, 43]),
      encodeQueueResponse([44]),
    ],
    steps: [
      { fetch: { appIds: [42, 43], protobuf: QUEUE_REQUEST_PROTOBUF } },
      { deliver: { appIds: [42, 43], expect: [43] } },
      { closeDialog: true },
      { openDialog: true },
      // Reopening renders Steam's cached queue without any queue request. Its
      // first render prefixes the shown queue item, and refreshed store data
      // now matches everything, so the next batch needs the cached batch
      // template rather than a fresh permit.
      { match: [999, 42, 43] },
      { deliver: { appIds: [999, 42, 43], expect: [44] } },
      // AppIDs this page never saw in a queue response stay with Steam as-is.
      { match: [45, 46] },
      { deliver: { appIds: [45, 46], expect: [45, 46] } },
    ],
    successfulIgnores: [999, 42, 43],
  });
  assert.deepEqual(result.delivered, [[43], [44], [45, 46]]);
  assert.deepEqual(result.calls, [
    ["queue", QUEUE_REQUEST_PROTOBUF],
    ["store-items", [42, 43]],
    ["prepare", [42, 43], [6, 7]],
    ["ignore", 42],
    ["store-items", [999, 42, 43]],
    ["prepare", [999, 42, 43], [6, 7]],
    ["ignore", 999],
    ["ignore", 42],
    ["ignore", 43],
    ["queue", QUEUE_REBUILD_PROTOBUF],
    ["store-items", [44]],
    ["prepare", [44], [6, 7]],
    ["store-items", [45, 46]],
    ["prepare", [45, 46], [6, 7]],
  ]);
});
