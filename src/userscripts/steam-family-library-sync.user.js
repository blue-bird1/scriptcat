// ==UserScript==
// @name               Steam Family Library Sync
// @name:zh-CN         Steam 家庭库同步
// @namespace          https://github.com/blue-bird1/scriptcat
// @version            1.0.1
// @description        Preview shared Steam Family games and ignore selected titles as played on another platform
// @description:zh-CN  预览 Steam 家庭库共享游戏，将勾选的游戏忽略为「已在其他平台游玩」
// @author             blue-bird1
// @match              https://store.steampowered.com/*
// @noframes
// @grant              none
// @run-at             document-idle
// @license            MIT
// @downloadURL        https://raw.githubusercontent.com/blue-bird1/scriptcat/main/steam-family-library-sync.user.js
// @updateURL          https://raw.githubusercontent.com/blue-bird1/scriptcat/main/steam-family-library-sync.user.js
// ==/UserScript==

/* global BigInt */

import { startFamilyLibrarySync } from "../lib/steam/family-library-sync-store.js";

startFamilyLibrarySync();
