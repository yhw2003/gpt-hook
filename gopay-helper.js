// ==UserScript==
// @name         GoPay Helper Integrated
// @namespace    local.gopay.helper.integrated
// @version      3.0.2
// @description  Autofill GoPay phone, select country code, save multiple numbers, capture 429, and directly create linking URL.
// @match        https://app.midtrans.com/snap/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
  "use strict";

  const VERSION = "3.0.2";
  const REDIRECT_DELAY_MS = 800;
  const RETURN_DELAY_MS = 1200;

  const KEY_COUNTRY = "gopay_autofill_country";
  const KEY_PHONE = "gopay_autofill_phone";
  const KEY_PROFILES = "gopay_profiles_v3";
  const KEY_ACTIVE_PROFILE = "gopay_active_profile_v3";
  const KEY_LAST_PAYLOAD = "gopay_last_linking_payload";
  const KEY_LAST_STATUS = "gopay_last_linking_status";
  const KEY_LAST_RESPONSE = "gopay_last_linking_response";
  const KEY_LAST_LINK = "gopay_last_linking_url";
  const KEY_RETURN_URL = "gopay_return_url_after_callback";
  const KEY_AUTO_SELECT = "gopay_auto_select_country";

  let started = false;
  let minimized = false;
  let helperRequestDepth = 0;
  let lastAutoKey = "";
  let lastRoute = "";
  let bootTimer = 0;

  function normalizeDigits(value) {
    return String(value || "").replace(/[^\d]/g, "");
  }

  function normalizeCountryCode(value) {
    return normalizeDigits(value).replace(/^0+/, "") || "62";
  }

  function normalizePhone(value) {
    return normalizeDigits(value);
  }

  function safeJsonParse(text, fallback) {
    try {
      return JSON.parse(text);
    } catch {
      return fallback;
    }
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    }[ch]));
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function nowId() {
    return `p_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function formatProfile(profile) {
    if (!profile || !profile.phoneNumber) return "未选择号码";
    return `+${profile.countryCode} ${profile.phoneNumber}`;
  }

  function compactText(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }

  function isEnabledAutoSelectCountry() {
    const stored = localStorage.getItem(KEY_AUTO_SELECT);
    return stored == null ? true : stored === "1";
  }

  function setEnabledAutoSelectCountry(enabled) {
    localStorage.setItem(KEY_AUTO_SELECT, enabled ? "1" : "0");
  }

  function sanitizeProfile(raw) {
    const countryCode = normalizeCountryCode(raw?.countryCode || raw?.country || raw?.code);
    const phoneNumber = normalizePhone(raw?.phoneNumber || raw?.phone || raw?.number);
    if (!phoneNumber) return null;

    return {
      id: String(raw?.id || nowId()),
      countryCode,
      phoneNumber,
      createdAt: Number(raw?.createdAt || Date.now()),
      updatedAt: Number(raw?.updatedAt || Date.now())
    };
  }

  function dedupeProfiles(profiles) {
    const seen = new Set();
    const clean = [];

    profiles.forEach((item) => {
      const profile = sanitizeProfile(item);
      if (!profile) return;

      const key = `${profile.countryCode}|${profile.phoneNumber}`;
      if (seen.has(key)) return;

      seen.add(key);
      clean.push(profile);
    });

    return clean;
  }

  function getProfiles() {
    const parsed = safeJsonParse(localStorage.getItem(KEY_PROFILES) || "[]", []);
    let profiles = Array.isArray(parsed) ? dedupeProfiles(parsed) : [];

    const legacyCountry = normalizeCountryCode(localStorage.getItem(KEY_COUNTRY));
    const legacyPhone = normalizePhone(localStorage.getItem(KEY_PHONE));

    if (legacyPhone && !profiles.some((item) => (
      item.countryCode === legacyCountry && item.phoneNumber === legacyPhone
    ))) {
      profiles.unshift({
        id: nowId(),
        countryCode: legacyCountry,
        phoneNumber: legacyPhone,
        createdAt: Date.now(),
        updatedAt: Date.now()
      });
      saveProfiles(profiles);
    }

    return profiles;
  }

  function saveProfiles(profiles) {
    localStorage.setItem(KEY_PROFILES, JSON.stringify(dedupeProfiles(profiles)));
  }

  function getActiveProfile() {
    const profiles = getProfiles();
    const activeId = localStorage.getItem(KEY_ACTIVE_PROFILE);
    const active = profiles.find((item) => item.id === activeId) || profiles[0] || null;

    if (active) {
      saveLegacyConfig(active);
      return active;
    }

    return {
      id: "",
      countryCode: normalizeCountryCode(localStorage.getItem(KEY_COUNTRY)),
      phoneNumber: normalizePhone(localStorage.getItem(KEY_PHONE)),
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
  }

  function setActiveProfile(id) {
    if (id) localStorage.setItem(KEY_ACTIVE_PROFILE, id);
  }

  function saveLegacyConfig(profile) {
    localStorage.setItem(KEY_COUNTRY, normalizeCountryCode(profile?.countryCode));
    localStorage.setItem(KEY_PHONE, normalizePhone(profile?.phoneNumber));
  }

  function upsertProfile(countryCode, phoneNumber) {
    const next = {
      countryCode: normalizeCountryCode(countryCode),
      phoneNumber: normalizePhone(phoneNumber)
    };

    if (!next.phoneNumber) return null;

    const profiles = getProfiles();
    let profile = profiles.find((item) => (
      item.countryCode === next.countryCode && item.phoneNumber === next.phoneNumber
    ));

    if (profile) {
      profile.updatedAt = Date.now();
    } else {
      profile = {
        id: nowId(),
        countryCode: next.countryCode,
        phoneNumber: next.phoneNumber,
        createdAt: Date.now(),
        updatedAt: Date.now()
      };
      profiles.unshift(profile);
    }

    saveProfiles(profiles);
    setActiveProfile(profile.id);
    saveLegacyConfig(profile);
    return profile;
  }

  function removeActiveProfile() {
    const active = getActiveProfile();
    if (!active?.id) return false;

    const profiles = getProfiles().filter((item) => item.id !== active.id);
    saveProfiles(profiles);

    const next = profiles[0] || null;
    if (next) {
      setActiveProfile(next.id);
      saveLegacyConfig(next);
    } else {
      localStorage.removeItem(KEY_ACTIVE_PROFILE);
      localStorage.removeItem(KEY_PHONE);
    }

    return true;
  }

  function clearConfig() {
    [
      KEY_COUNTRY,
      KEY_PHONE,
      KEY_PROFILES,
      KEY_ACTIVE_PROFILE,
      KEY_LAST_PAYLOAD,
      KEY_LAST_STATUS,
      KEY_LAST_RESPONSE,
      KEY_LAST_LINK,
      KEY_RETURN_URL,
      KEY_AUTO_SELECT
    ].forEach((key) => localStorage.removeItem(key));

    lastAutoKey = "";

    refreshPanelFields();
    setLog("已清除全部号码、配置和抓取记录。");
  }

  function getAccountId() {
    return location.href.match(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
    )?.[0] || "";
  }

  function isRedirectionPage(url = location.href) {
    return /\/snap\/v4\/redirection\//i.test(String(url || ""));
  }

  function isGopayCallbackPage(url = location.href) {
    return /\/snap\/v3\/callback\/gopay\/linking\//i.test(String(url || ""));
  }

  function getSavedReturnUrl() {
    return localStorage.getItem(KEY_RETURN_URL) || "";
  }

  function saveReturnUrl() {
    if (isRedirectionPage(location.href)) {
      localStorage.setItem(KEY_RETURN_URL, location.href);
      return location.href;
    }

    return getSavedReturnUrl();
  }

  function maybeReturnFromCallback() {
    if (!isGopayCallbackPage(location.href)) return false;

    const params = new URLSearchParams(location.search || "");
    const success = params.get("success");
    const returnUrl = getSavedReturnUrl();

    if (success !== "true") {
      setLog(`当前是 GoPay callback，但 success=${success || "[空]"}，不自动返回。`);
      return false;
    }

    if (!returnUrl) {
      setLog("绑定 callback 成功，但没有保存原支付页地址，无法自动返回。");
      return false;
    }

    if (returnUrl === location.href) return false;

    setLog(`绑定成功，${RETURN_DELAY_MS}ms 后返回原支付页：\n${returnUrl}`);

    setTimeout(() => {
      location.href = returnUrl;
    }, RETURN_DELAY_MS);

    return true;
  }

  function getUrl(input) {
    if (typeof input === "string") return input;
    if (input instanceof URL) return input.href;
    if (input && typeof input.url === "string") return input.url;
    return String(input || "");
  }

  function absoluteUrl(url) {
    return new URL(url, location.origin).href;
  }

  function isLinkingUrl(url) {
    return /\/snap\/v3\/accounts\/[^/?#]+\/linking(?:[?#]|$)/i.test(String(url || ""));
  }

  function bodyToText(body) {
    if (!body) return "";
    if (typeof body === "string") return body;
    if (body instanceof URLSearchParams) return body.toString();
    if (body instanceof FormData) {
      return JSON.stringify(Object.fromEntries(body.entries()));
    }
    if (typeof body === "object") {
      try {
        return JSON.stringify(body);
      } catch {
        return "";
      }
    }
    return String(body);
  }

  function findUrl(obj) {
    if (!obj) return null;

    if (typeof obj === "string") {
      const trimmed = obj.trim();
      if (/^https?:\/\//i.test(trimmed)) return trimmed;
      if (trimmed.startsWith("/")) return absoluteUrl(trimmed);

      const match = trimmed.match(/https?:\/\/[^\s"'<>]+/i);
      return match ? match[0] : null;
    }

    if (Array.isArray(obj)) {
      for (const item of obj) {
        const found = findUrl(item);
        if (found) return found;
      }
      return null;
    }

    if (typeof obj === "object") {
      const priorityKeys = [
        "redirect_url",
        "redirectUrl",
        "deeplink_url",
        "deeplinkUrl",
        "web_url",
        "webUrl",
        "url",
        "href"
      ];

      for (const key of priorityKeys) {
        if (Object.prototype.hasOwnProperty.call(obj, key)) {
          const found = findUrl(obj[key]);
          if (found) return found;
        }
      }

      for (const value of Object.values(obj)) {
        const found = findUrl(value);
        if (found) return found;
      }
    }

    return null;
  }

  function setLog(text, append = false) {
    const line = String(text || "");
    console.log("[GoPay Helper]", line);

    const log = document.querySelector("#gopay-helper-log");
    if (log) {
      log.textContent = append ? `${log.textContent}\n${line}` : line;
      log.scrollTop = log.scrollHeight;
    }
  }

  function saveCapturedPayload(body) {
    const text = bodyToText(body);
    if (text) localStorage.setItem(KEY_LAST_PAYLOAD, text);
  }

  function saveCapturedStatus(status, statusText, responseText) {
    const statusLine = `${status} ${statusText || ""}`.trim();
    const bodyText = String(responseText || "");

    localStorage.setItem(KEY_LAST_STATUS, statusLine);
    localStorage.setItem(KEY_LAST_RESPONSE, bodyText.slice(0, 5000));

    setLog(
      `已抓取页面原始 linking 响应:\n` +
      `Status: ${statusLine}\n\n` +
      `${bodyText || "[empty response]"}`
    );

    if (status === 429 || status === 0) {
      maybeAutoDirect(status);
    }
  }

  function maybeAutoDirect(status) {
    const profile = getActiveProfile();
    const accountId = getAccountId();
    const key = `${accountId}|${profile.countryCode}|${profile.phoneNumber}|${status}`;

    if (!accountId || !profile.phoneNumber) {
      setLog("抓到 429/0，但没有已保存手机号，未自动直连。", true);
      return;
    }

    if (lastAutoKey === key) {
      setLog("同一号码已自动直连过一次，避免重复请求。", true);
      return;
    }

    lastAutoKey = key;
    setLog(`抓到 ${status}，将在 600ms 后自动直连重试。`, true);

    setTimeout(() => {
      createLinkingDirect("auto-captured-response");
    }, 600);
  }

  function hookFetch() {
    const originalFetch = window.fetch;
    if (!originalFetch || originalFetch.__gopayHooked) return;

    const hookedFetch = function (input, init = {}) {
      const url = getUrl(input);
      const linking = isLinkingUrl(url);
      const isHelperRequest = helperRequestDepth > 0;

      if (linking && !isHelperRequest) {
        if (init?.body) {
          saveCapturedPayload(init.body);
        } else if (input && typeof input.clone === "function") {
          input.clone().text().then(saveCapturedPayload).catch(() => {});
        }
      }

      return originalFetch.apply(this, arguments).then((res) => {
        if (linking && !isHelperRequest) {
          res.clone().text()
            .then((text) => saveCapturedStatus(res.status, res.statusText, text))
            .catch(() => saveCapturedStatus(res.status, res.statusText, ""));
        }
        return res;
      });
    };

    hookedFetch.__gopayHooked = true;
    window.fetch = hookedFetch;
  }

  function hookXHR() {
    const proto = window.XMLHttpRequest?.prototype;
    if (!proto || proto.__gopayHooked) return;

    const originalOpen = proto.open;
    const originalSend = proto.send;

    proto.open = function (method, url) {
      this.__gopayUrl = getUrl(url);
      return originalOpen.apply(this, arguments);
    };

    proto.send = function (body) {
      const linking = isLinkingUrl(this.__gopayUrl || "");
      const isHelperRequest = helperRequestDepth > 0;

      if (linking && !isHelperRequest) {
        saveCapturedPayload(body);

        this.addEventListener("loadend", () => {
          let text = "";
          try {
            text = this.responseText || "";
          } catch {}

          saveCapturedStatus(this.status, this.statusText, text);
        });
      }

      return originalSend.apply(this, arguments);
    };

    proto.__gopayHooked = true;
  }

  function setValue(el, value) {
    if (!el) return;

    const proto = el instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;

    if (setter) setter.call(el, value);
    else el.value = value;

    el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, composed: true }));
  }

  function isVisible(el) {
    if (!el || el.closest?.("#gopay-helper-panel")) return false;

    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);

    return rect.width > 0 &&
      rect.height > 0 &&
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      !el.disabled &&
      !el.readOnly;
  }

  function dispatchMouseSequence(target, clientX, clientY) {
    if (!target) return false;

    const eventInit = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX,
      clientY,
      screenX: clientX,
      screenY: clientY
    };

    ["pointerover", "mouseover", "pointermove", "mousemove", "pointerdown", "mousedown", "pointerup", "mouseup", "click"].forEach((type) => {
      try {
        const Ctor = type.startsWith("pointer") && window.PointerEvent
          ? window.PointerEvent
          : window.MouseEvent;
        target.dispatchEvent(new Ctor(type, {
          ...eventInit,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
          button: 0,
          buttons: type.endsWith("down") ? 1 : 0
        }));
      } catch {}
    });

    return true;
  }

  function triggerClick(el, pointMode = "center") {
    if (!el) return false;

    try {
      el.scrollIntoView({ block: "center", inline: "center" });
    } catch {}

    try {
      el.focus?.({ preventScroll: true });
    } catch {}

    const rect = el.getBoundingClientRect?.();
    const clientX = rect
      ? Math.max(rect.left + 8, Math.min(rect.left + rect.width / 2, rect.right - 8))
      : 0;
    const clientY = rect
      ? (pointMode === "left" ? rect.top + rect.height / 2 : rect.top + rect.height / 2)
      : 0;
    const realTarget = rect ? (document.elementFromPoint(clientX, clientY) || el) : el;
    dispatchMouseSequence(realTarget, clientX, clientY);

    try {
      el.click?.();
    } catch {}

    return true;
  }

  function clickAt(clientX, clientY) {
    const target = document.elementFromPoint(clientX, clientY);
    if (!target || target.closest?.("#gopay-helper-panel")) return null;

    dispatchMouseSequence(target, clientX, clientY);
    try {
      target.click?.();
    } catch {}

    return target;
  }

  function pressKey(el, key) {
    if (!el) return;

    const keyMap = {
      Enter: 13,
      ArrowDown: 40,
      Escape: 27
    };
    const code = keyMap[key] || 0;
    const eventInit = {
      bubbles: true,
      cancelable: true,
      composed: true,
      key,
      code: key,
      keyCode: code,
      which: code
    };

    ["keydown", "keypress", "keyup"].forEach((type) => {
      try {
        el.dispatchEvent(new KeyboardEvent(type, eventInit));
      } catch {}
    });
  }

  function findPhoneInput() {
    const inputs = [...document.querySelectorAll("input")]
      .filter((el) => !el.closest("#gopay-helper-panel"))
      .filter(isVisible);

    const tel = inputs.find((el) => el.type === "tel");
    if (tel) return tel;

    const byAttr = inputs.find((el) => {
      const text = [
        el.id,
        el.name,
        el.placeholder,
        el.autocomplete,
        el.getAttribute("aria-label"),
        el.getAttribute("data-testid"),
        el.className
      ].filter(Boolean).join(" ").toLowerCase();

      return /phone|mobile|number|nomor|telepon|handphone|msisdn/.test(text);
    });

    return byAttr || inputs[0] || null;
  }

  function clickableAncestor(el) {
    return el?.closest?.("button,[role='button'],[role='option'],[role='menuitem'],li,div") || el;
  }

  function getElementText(el) {
    return compactText([
      el?.innerText,
      el?.textContent,
      el?.getAttribute?.("aria-label"),
      el?.getAttribute?.("title")
    ].filter(Boolean).join(" "));
  }

  function distanceScore(a, b) {
    if (!a || !b) return Number.MAX_SAFE_INTEGER;

    const ax = a.left + a.width / 2;
    const ay = a.top + a.height / 2;
    const bx = b.left + b.width / 2;
    const by = b.top + b.height / 2;

    return Math.abs(ax - bx) + Math.abs(ay - by);
  }

  function findCountryTrigger() {
    const phoneInput = findPhoneInput();
    const phoneRect = phoneInput?.getBoundingClientRect?.() || null;

    if (phoneRect) {
      const y = phoneRect.top + phoneRect.height / 2;
      const startX = Math.max(0, phoneRect.left - 140);
      const endX = Math.max(0, phoneRect.left - 4);
      const seen = new Set();
      const pointCandidates = [];

      for (let x = endX; x >= startX; x -= 8) {
        const raw = document.elementFromPoint(x, y);
        if (!raw || raw.closest?.("#gopay-helper-panel")) continue;

        let cur = raw;
        while (cur && cur !== document.body && cur !== document.documentElement) {
          if (seen.has(cur)) {
            cur = cur.parentElement;
            continue;
          }
          seen.add(cur);

          if (isVisible(cur)) {
            const text = getElementText(cur);
            const rect = cur.getBoundingClientRect();
            const plusCount = (text.match(/\+\s*\d{1,4}/g) || []).length;
            const looksLikeCountry = plusCount >= 1 &&
              plusCount <= 2 &&
              rect.width >= 38 &&
              rect.width <= 170 &&
              rect.height >= 24 &&
              rect.height <= Math.max(72, phoneRect.height + 24) &&
              rect.right <= phoneRect.left + 12 &&
              Math.abs((rect.top + rect.height / 2) - y) <= 36;

            if (looksLikeCountry) {
              pointCandidates.push({
                el: clickableAncestor(cur),
                text,
                score: Math.abs(rect.right - phoneRect.left) + Math.abs(rect.height - phoneRect.height)
              });
              break;
            }
          }

          cur = cur.parentElement;
        }
      }

      pointCandidates.sort((a, b) => a.score - b.score);
      if (pointCandidates[0]?.el) return pointCandidates[0].el;
    }

    const nodes = [
      ...document.querySelectorAll("button,[role='button'],[aria-haspopup],div,span")
    ].filter((el) => !el.closest("#gopay-helper-panel")).filter(isVisible);

    const candidates = [];
    const seen = new Set();

    nodes.forEach((el) => {
      const text = getElementText(el);
      if (!/\+\d{1,4}\b/.test(text) && !/country|negara|kode|phone/i.test(text)) return;

      const clickable = clickableAncestor(el);
      if (!clickable || seen.has(clickable)) return;
      seen.add(clickable);

      const rect = clickable.getBoundingClientRect();
      const score = phoneRect ? distanceScore(rect, phoneRect) : 0;
      const hasCode = /\+\d{1,4}\b/.test(text) ? -500 : 0;
      const leftOfInput = phoneRect && rect.right <= phoneRect.left + 24 ? -250 : 0;

      candidates.push({
        el: clickable,
        text,
        score: score + hasCode + leftOfInput
      });
    });

    candidates.sort((a, b) => a.score - b.score);
    return candidates[0]?.el || null;
  }

  function currentDisplayedCountryText() {
    const trigger = findCountryTrigger();
    return getElementText(trigger);
  }

  function findCountrySearchInput() {
    const inputs = [...document.querySelectorAll("input")]
      .filter((el) => !el.closest("#gopay-helper-panel"))
      .filter(isVisible);
    const phoneInput = findPhoneInput();

    return inputs
      .filter((el) => el !== phoneInput)
      .map((el) => {
        const text = [
          el.id,
          el.name,
          el.placeholder,
          el.getAttribute("aria-label"),
          el.getAttribute("data-testid"),
          el.className
        ].filter(Boolean).join(" ").toLowerCase();

        let score = 0;
        if (/country|negara|code|kode/.test(text)) score -= 1000;
        if (/search|type/.test(text)) score -= 500;
        if (el.placeholder) score -= 100;

        return { el, score };
      })
      .sort((a, b) => a.score - b.score)[0]?.el || null;
  }

  function findCountryOption(countryCode) {
    const code = normalizeCountryCode(countryCode);
    const plusPattern = new RegExp(`\\+\\s*${code}(?!\\d)`);
    const exactParenPattern = new RegExp(`\\(\\s*\\+\\s*${code}\\s*\\)`);
    const nodes = [
      ...document.querySelectorAll("button,[role='option'],[role='menuitem'],li,div,span,p")
    ].filter((el) => !el.closest("#gopay-helper-panel")).filter(isVisible);

    const candidates = [];
    const seen = new Set();

    nodes.forEach((el) => {
      const text = getElementText(el);
      if (!text || !plusPattern.test(text)) return;
      if (/link and pay|technical error|phone number|type country/i.test(text)) return;

      let clickable = clickableAncestor(el);
      if (!clickable || seen.has(clickable)) return;

      // Prefer the smallest visible row. Large menu containers contain many countries
      // and clicking their center usually does not select the target country.
      let best = clickable;
      let cur = el;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        if (cur.closest?.("#gopay-helper-panel")) break;
        if (!isVisible(cur)) {
          cur = cur.parentElement;
          continue;
        }

        const curText = getElementText(cur);
        const curRect = cur.getBoundingClientRect();
        const plusCount = (curText.match(/\+\s*\d{1,4}/g) || []).length;
        const rowLike = curRect.height >= 24 &&
          curRect.height <= 96 &&
          curRect.width >= 120 &&
          plusPattern.test(curText) &&
          plusCount <= 2;

        if (rowLike) {
          best = cur;
          break;
        }

        cur = cur.parentElement;
      }

      clickable = clickableAncestor(best);
      if (!clickable || seen.has(clickable)) return;
      seen.add(clickable);

      const finalText = getElementText(clickable);
      const rect = clickable.getBoundingClientRect();
      const plusCount = (finalText.match(/\+\s*\d{1,4}/g) || []).length;
      let score = 0;
      if (plusPattern.test(finalText)) score -= 1000;
      if (exactParenPattern.test(finalText)) score -= 800;
      if (clickable.getAttribute("role") === "option") score -= 300;
      if (plusCount === 1) score -= 400;
      if (plusCount > 1) score += plusCount * 700;
      if (rect.height > 110) score += 1800;
      if (rect.width > window.innerWidth * 0.8) score += 1000;
      score += Math.min(finalText.length, 300);

      candidates.push({ el: clickable, text: finalText, score });
    });

    candidates.sort((a, b) => a.score - b.score);
    return candidates[0]?.el || null;
  }

  async function selectCountryCode(countryCode, quiet = false) {
    const code = normalizeCountryCode(countryCode);
    const selectedText = currentDisplayedCountryText();

    if (new RegExp(`\\+\\s*${code}(?!\\d)`).test(selectedText)) {
      if (!quiet) setLog(`国家码已是 +${code}。`, true);
      return true;
    }

    const trigger = findCountryTrigger();
    if (!trigger) {
      if (!quiet) setLog("未找到国家码下拉入口；直连请求仍会使用面板国家码。", true);
      return false;
    }

    triggerClick(trigger);
    await sleep(350);

    let searchInput = findCountrySearchInput();

    if (!searchInput) {
      const phoneInput = findPhoneInput();
      const phoneRect = phoneInput?.getBoundingClientRect?.();

      // Fallback for this GoPay page: click the country chip area immediately
      // left of the phone input, then search again for the dropdown search box.
      if (phoneRect) {
        clickAt(Math.max(0, phoneRect.left - 46), phoneRect.top + phoneRect.height / 2);
        await sleep(500);
        searchInput = findCountrySearchInput();
      }
    }

    if (searchInput) {
      try {
        searchInput.focus({ preventScroll: true });
      } catch {}
      setValue(searchInput, code);
      await sleep(650);
    }

    let option = findCountryOption(code);

    if (!option) {
      const scrollables = [...document.querySelectorAll("div,ul,section")]
        .filter((el) => !el.closest("#gopay-helper-panel"))
        .filter((el) => isVisible(el) && el.scrollHeight > el.clientHeight + 20)
        .sort((a, b) => b.clientHeight - a.clientHeight);

      for (const box of scrollables.slice(0, 3)) {
        for (let i = 0; i < 8 && !option; i += 1) {
          box.scrollTop = Math.floor((box.scrollHeight - box.clientHeight) * (i / 7));
          await sleep(120);
          option = findCountryOption(code);
        }
        if (option) break;
      }
    }

    if (!option) {
      if (!quiet) {
        setLog(
          `未找到 +${code} 的国家选项。\n` +
          `如果页面 UI 拦截脚本点击，可手动点国家码；直连请求不受影响。`,
          true
        );
      }
      return false;
    }

    triggerClick(option, "left");
    await sleep(350);

    const afterText = currentDisplayedCountryText();
    let ok = new RegExp(`\\+\\s*${code}(?!\\d)`).test(afterText);

    if (!ok && searchInput) {
      pressKey(searchInput, "ArrowDown");
      await sleep(100);
      pressKey(searchInput, "Enter");
      await sleep(700);
      ok = new RegExp(`\\+\\s*${code}(?!\\d)`).test(currentDisplayedCountryText());
    }

    if (!quiet) {
      setLog(
        ok
          ? `已自动选择国家码 +${code}。`
          : `已点击 +${code} 选项，但页面未确认切换；直连请求仍会使用 +${code}。`,
        true
      );
    }

    return ok;
  }

  async function autoFill(options = {}) {
    const {
      selectCountry = isEnabledAutoSelectCountry(),
      quiet = false
    } = options;

    const profile = getActiveProfile();

    if (!profile.phoneNumber) {
      setLog("请先填写手机号并保存。");
      return false;
    }

    let countryOk = false;
    if (selectCountry) {
      countryOk = await selectCountryCode(profile.countryCode, quiet);
    }

    const input = findPhoneInput();
    if (!input) {
      setLog("未找到手机号输入框。");
      return false;
    }

    setValue(input, profile.phoneNumber);

    if (!quiet) {
      setLog(
        `已填写手机号。\n` +
        `国家码: +${profile.countryCode}\n` +
        `手机号: ${profile.phoneNumber}\n` +
        `国家码 UI: ${selectCountry ? (countryOk ? "已切换" : "未确认，直连仍使用面板国家码") : "未尝试"}`
      );
    }

    return true;
  }

  async function createLinkingDirect(reason = "manual") {
    const accountId = getAccountId();
    const profile = getActiveProfile();

    if (!accountId) {
      setLog("没有从当前 URL 找到 accountId，无法创建 linking。");
      return null;
    }

    if (!profile.phoneNumber) {
      setLog("请先保存一个手机号。");
      return null;
    }

    const url = `${location.origin}/snap/v3/accounts/${accountId}/linking`;
    const returnUrl = saveReturnUrl();
    const payload = {
      type: "gopay",
      country_code: profile.countryCode,
      phone_number: profile.phoneNumber
    };

    setLog(
      `开始${reason.startsWith("auto") ? "自动" : "手动"}直连创建 linking...\n` +
      `URL: ${url}\n` +
      `Return: ${returnUrl || "[未保存]"}\n` +
      `Payload:\n${JSON.stringify(payload, null, 2)}`
    );

    helperRequestDepth += 1;

    try {
      const res = await fetch(url, {
        method: "POST",
        credentials: "include",
        headers: {
          "Accept": "application/json",
          "Content-Type": "application/json"
        },
        body: JSON.stringify(payload)
      });

      const text = await res.text();

      localStorage.setItem(KEY_LAST_PAYLOAD, JSON.stringify(payload));
      localStorage.setItem(KEY_LAST_STATUS, `${res.status} ${res.statusText}`.trim());
      localStorage.setItem(KEY_LAST_RESPONSE, text.slice(0, 5000));

      setLog(
        `直连 linking 响应:\n` +
        `Status: ${res.status} ${res.statusText}\n\n` +
        `${text || "[empty response]"}`
      );

      if (res.status !== 201) return null;

      let link = null;
      try {
        link = findUrl(JSON.parse(text));
      } catch {
        link = findUrl(text);
      }

      if (!link) {
        setLog(`返回 201，但没有找到跳转链接。\n\n${text || "[empty response]"}`);
        return null;
      }

      localStorage.setItem(KEY_LAST_LINK, link);

      try {
        navigator.clipboard?.writeText(link);
      } catch {}

      setLog(`直连成功，已获取绑定链接，${REDIRECT_DELAY_MS}ms 后跳转：\n${link}`);

      setTimeout(() => {
        location.href = link;
      }, REDIRECT_DELAY_MS);

      return link;
    } catch (err) {
      localStorage.setItem(KEY_LAST_STATUS, "FETCH_ERROR");
      localStorage.setItem(KEY_LAST_RESPONSE, String(err?.stack || err).slice(0, 5000));
      setLog(`直连请求失败:\n${err?.stack || err}`);
      return null;
    } finally {
      helperRequestDepth -= 1;
    }
  }

  function panelHtml() {
    const active = getActiveProfile();
    const autoSelect = isEnabledAutoSelectCountry();

    return `
      <div style="font-weight:700;margin-bottom:8px;">GoPay 整合助手 v${escapeHtml(VERSION)}</div>

      <label style="display:block;margin-bottom:4px;">已保存号码</label>
      <div style="position:relative;margin-bottom:8px;">
        <select id="gopay-profile-select"
          style="width:100%;padding:8px 34px 8px 8px;box-sizing:border-box;color:#111!important;background:#fff!important;border:1px solid #ccc;border-radius:4px;appearance:auto;-webkit-appearance:auto;cursor:pointer;"></select>
        <span title="点击选择已保存号码"
          style="position:absolute;right:10px;top:50%;transform:translateY(-50%);color:#111;font-size:16px;line-height:1;pointer-events:none;">▼</span>
      </div>

      <label style="display:block;margin-bottom:4px;">国家码</label>
      <input id="gopay-country" value="${escapeHtml(active.countryCode)}" placeholder="例如 62 / 84 / 86"
        style="width:100%;margin-bottom:8px;padding:8px;box-sizing:border-box;color:#111!important;background:#fff!important;border:1px solid #ccc;border-radius:4px;">

      <label style="display:block;margin-bottom:4px;">手机号</label>
      <input id="gopay-phone" value="${escapeHtml(active.phoneNumber)}" placeholder="只填本地手机号，不带 + 和国家码"
        style="width:100%;margin-bottom:8px;padding:8px;box-sizing:border-box;color:#111!important;background:#fff!important;border:1px solid #ccc;border-radius:4px;">

      <label style="display:flex;gap:8px;align-items:center;margin:0 0 8px 0;">
        <input id="gopay-auto-country" type="checkbox" ${autoSelect ? "checked" : ""}
          style="width:14px;height:14px;margin:0;">
        <span>填写时尝试自动选择页面国家码</span>
      </label>

      <button id="gopay-save-fill"
        style="width:100%;padding:8px;background:#16a34a;color:white;border:0;border-radius:6px;cursor:pointer;margin-bottom:8px;">
        保存/更新并填写
      </button>

      <button id="gopay-fill-country"
        style="width:100%;padding:8px;background:#2563eb;color:white;border:0;border-radius:6px;cursor:pointer;margin-bottom:8px;">
        立即填写并选择国家码
      </button>

      <button id="gopay-direct"
        style="width:100%;padding:8px;background:#f97316;color:white;border:0;border-radius:6px;cursor:pointer;margin-bottom:8px;">
        直接创建绑定链接
      </button>

      <button id="gopay-delete-profile"
        style="width:100%;padding:8px;background:#b45309;color:white;border:0;border-radius:6px;cursor:pointer;margin-bottom:8px;">
        删除当前号码
      </button>

      <button id="gopay-show"
        style="width:100%;padding:8px;background:#7c3aed;color:white;border:0;border-radius:6px;cursor:pointer;margin-bottom:8px;">
        查看最近抓取结果
      </button>

      <button id="gopay-clear"
        style="width:100%;padding:8px;background:#dc2626;color:white;border:0;border-radius:6px;cursor:pointer;margin-bottom:8px;">
        清除全部配置
      </button>

      <button id="gopay-hide"
        style="width:100%;padding:8px;background:#4b5563;color:white;border:0;border-radius:6px;cursor:pointer;margin-bottom:8px;">
        隐藏面板
      </button>

      <pre id="gopay-helper-log"
        style="white-space:pre-wrap;margin:0;max-height:190px;overflow:auto;background:#030712;padding:8px;border-radius:6px;color:#d1d5db;">脚本已加载。</pre>
    `;
  }

  function renderProfileSelect(panel = document.querySelector("#gopay-helper-panel")) {
    if (!panel) return;

    const select = panel.querySelector("#gopay-profile-select");
    if (!select) return;

    const profiles = getProfiles();
    const active = getActiveProfile();

    if (!profiles.length) {
      select.innerHTML = `<option value="">无已保存号码</option>`;
      return;
    }

    select.innerHTML = profiles.map((profile) => (
      `<option value="${escapeHtml(profile.id)}"${profile.id === active.id ? " selected" : ""}>` +
      `${escapeHtml(formatProfile(profile))}` +
      `</option>`
    )).join("");
  }

  function readPanelInput() {
    const panel = document.querySelector("#gopay-helper-panel");

    return {
      countryCode: normalizeCountryCode(panel?.querySelector("#gopay-country")?.value),
      phoneNumber: normalizePhone(panel?.querySelector("#gopay-phone")?.value)
    };
  }

  function refreshPanelFields() {
    const panel = document.querySelector("#gopay-helper-panel");
    if (!panel) return;

    const active = getActiveProfile();
    const countryInput = panel.querySelector("#gopay-country");
    const phoneInput = panel.querySelector("#gopay-phone");
    const autoCountry = panel.querySelector("#gopay-auto-country");

    if (countryInput) countryInput.value = active.countryCode || "62";
    if (phoneInput) phoneInput.value = active.phoneNumber || "";
    if (autoCountry) autoCountry.checked = isEnabledAutoSelectCountry();

    renderProfileSelect(panel);
  }

  function attachPanelEvents(panel) {
    panel.querySelector("#gopay-profile-select").onchange = async (event) => {
      const id = event.target.value;
      if (!id) return;

      setActiveProfile(id);
      refreshPanelFields();
      await autoFill({ selectCountry: isEnabledAutoSelectCountry() });
    };

    panel.querySelector("#gopay-auto-country").onchange = (event) => {
      setEnabledAutoSelectCountry(Boolean(event.target.checked));
      setLog(`自动选择国家码：${event.target.checked ? "已开启" : "已关闭"}`);
    };

    panel.querySelector("#gopay-save-fill").onclick = async () => {
      const input = readPanelInput();
      const saved = upsertProfile(input.countryCode, input.phoneNumber);

      if (!saved) {
        setLog("手机号为空，未保存。");
        return;
      }

      refreshPanelFields();
      await autoFill({ selectCountry: isEnabledAutoSelectCountry() });
    };

    panel.querySelector("#gopay-fill-country").onclick = async () => {
      const input = readPanelInput();
      const saved = upsertProfile(input.countryCode, input.phoneNumber);

      if (!saved) {
        setLog("手机号为空，无法填写。");
        return;
      }

      refreshPanelFields();
      await autoFill({ selectCountry: true });
    };

    panel.querySelector("#gopay-direct").onclick = async () => {
      const input = readPanelInput();
      const saved = upsertProfile(input.countryCode, input.phoneNumber);

      if (!saved) {
        setLog("手机号为空，无法直连创建绑定链接。");
        return;
      }

      refreshPanelFields();
      await autoFill({ selectCountry: isEnabledAutoSelectCountry(), quiet: true });
      await createLinkingDirect("manual");
    };

    panel.querySelector("#gopay-delete-profile").onclick = () => {
      if (removeActiveProfile()) {
        refreshPanelFields();
        setLog("已删除当前号码。");
      } else {
        setLog("没有可删除的已保存号码。");
      }
    };

    panel.querySelector("#gopay-show").onclick = () => {
      const payload = localStorage.getItem(KEY_LAST_PAYLOAD) || "[无]";
      const status = localStorage.getItem(KEY_LAST_STATUS) || "[无]";
      const response = localStorage.getItem(KEY_LAST_RESPONSE) || "[无]";
      const link = localStorage.getItem(KEY_LAST_LINK) || "[无]";
      const returnUrl = localStorage.getItem(KEY_RETURN_URL) || "[无]";

      setLog(`最近结果:\nStatus: ${status}\nLink: ${link}\nReturn: ${returnUrl}\nPayload:\n${payload}\n\nResponse:\n${response}`);
    };

    panel.querySelector("#gopay-clear").onclick = clearConfig;

    panel.querySelector("#gopay-hide").onclick = () => {
      minimized = true;
      panel.style.display = "none";
      showRestoreButton();
    };
  }

  function showRestoreButton() {
    if (!document.body) return;
    if (document.querySelector("#gopay-helper-restore")) return;

    const btn = document.createElement("button");
    btn.id = "gopay-helper-restore";
    btn.textContent = "显示 GoPay 面板";
    btn.style.cssText = `
      position: fixed !important;
      left: 16px !important;
      bottom: 16px !important;
      z-index: 2147483647 !important;
      padding: 8px 12px !important;
      background: #2563eb !important;
      color: #fff !important;
      border: 0 !important;
      border-radius: 6px !important;
      cursor: pointer !important;
      font-family: Arial, sans-serif !important;
      font-size: 13px !important;
    `;

    btn.onclick = () => {
      minimized = false;
      btn.remove();
      createPanel();
      const panel = document.querySelector("#gopay-helper-panel");
      if (panel) panel.style.display = "block";
    };

    document.body.appendChild(btn);
  }

  function createPanel() {
    if (!document.body) return;

    let panel = document.querySelector("#gopay-helper-panel");
    if (panel) return;

    panel = document.createElement("div");
    panel.id = "gopay-helper-panel";
    panel.style.cssText = `
      position: fixed !important;
      left: 16px !important;
      bottom: 16px !important;
      z-index: 2147483647 !important;
      width: 360px !important;
      max-width: calc(100vw - 32px) !important;
      padding: 12px !important;
      background: #111827 !important;
      color: #ffffff !important;
      border-radius: 10px !important;
      font-family: Arial, sans-serif !important;
      font-size: 13px !important;
      line-height: 1.35 !important;
      box-shadow: 0 8px 24px rgba(0,0,0,.45) !important;
    `;

    panel.innerHTML = panelHtml();
    document.body.appendChild(panel);

    renderProfileSelect(panel);
    attachPanelEvents(panel);

    if (minimized) {
      panel.style.display = "none";
      showRestoreButton();
      return;
    }

    setTimeout(() => autoFill({ selectCountry: false, quiet: true }), 500);
  }

  function installGlobals() {
    window.__gopayPanelState = function () {
      return {
        version: VERSION,
        href: location.href,
        accountId: getAccountId(),
        bodyReady: Boolean(document.body),
        minimized,
        panelExists: Boolean(document.querySelector("#gopay-helper-panel")),
        restoreExists: Boolean(document.querySelector("#gopay-helper-restore")),
        autoSelectCountry: isEnabledAutoSelectCountry(),
        activeProfile: getActiveProfile(),
        profiles: getProfiles(),
        lastStatus: localStorage.getItem(KEY_LAST_STATUS) || "",
        lastLink: localStorage.getItem(KEY_LAST_LINK) || "",
        returnUrl: localStorage.getItem(KEY_RETURN_URL) || ""
      };
    };

    window.__showGopayPanel = function () {
      minimized = false;

      const restore = document.querySelector("#gopay-helper-restore");
      if (restore) restore.remove();

      createPanel();
      const panel = document.querySelector("#gopay-helper-panel");
      if (panel) panel.style.display = "block";

      return panel;
    };

    window.__directGopayLinking = function () {
      return createLinkingDirect("manual-console");
    };

    window.__returnGopayOriginalPage = function () {
      const returnUrl = getSavedReturnUrl();
      if (returnUrl) location.href = returnUrl;
      return returnUrl;
    };

    window.__gopayFill = function () {
      return autoFill({ selectCountry: isEnabledAutoSelectCountry() });
    };

    window.__gopaySelectCountry = function (countryCode) {
      return selectCountryCode(countryCode || getActiveProfile().countryCode);
    };

    window.__gopayDebugCountry = function () {
      const phoneInput = findPhoneInput();
      const trigger = findCountryTrigger();
      const phoneRect = phoneInput?.getBoundingClientRect?.();
      const triggerRect = trigger?.getBoundingClientRect?.();

      return {
        phoneInput: phoneInput ? {
          tag: phoneInput.tagName,
          type: phoneInput.type,
          value: phoneInput.value,
          rect: phoneRect ? {
            left: phoneRect.left,
            top: phoneRect.top,
            width: phoneRect.width,
            height: phoneRect.height
          } : null
        } : null,
        trigger: trigger ? {
          tag: trigger.tagName,
          text: getElementText(trigger),
          rect: triggerRect ? {
            left: triggerRect.left,
            top: triggerRect.top,
            width: triggerRect.width,
            height: triggerRect.height
          } : null
        } : null,
        displayedCountryText: currentDisplayedCountryText()
      };
    };

    window.__clearGopayConfig = clearConfig;
  }

  function watchRouteChanges() {
    const originalPushState = history.pushState;
    const originalReplaceState = history.replaceState;

    function onRouteChange() {
      clearTimeout(bootTimer);
      bootTimer = setTimeout(() => {
        lastRoute = location.href;
        createPanel();
        autoFill({ selectCountry: false, quiet: true });
      }, 350);
    }

    if (!history.pushState.__gopayHooked) {
      history.pushState = function () {
        const result = originalPushState.apply(this, arguments);
        onRouteChange();
        return result;
      };
      history.pushState.__gopayHooked = true;
    }

    if (!history.replaceState.__gopayHooked) {
      history.replaceState = function () {
        const result = originalReplaceState.apply(this, arguments);
        onRouteChange();
        return result;
      };
      history.replaceState.__gopayHooked = true;
    }

    window.addEventListener("hashchange", onRouteChange, true);
    window.addEventListener("popstate", onRouteChange, true);
  }

  function boot() {
    hookFetch();
    hookXHR();
    installGlobals();

    if (maybeReturnFromCallback()) return;

    saveReturnUrl();

    if (started && lastRoute === location.href) return;

    if (!document.body) {
      setTimeout(boot, 100);
      return;
    }

    started = true;
    lastRoute = location.href;

    createPanel();
    watchRouteChanges();

    const observer = new MutationObserver(() => {
      if (!document.body) return;

      if (minimized) {
        showRestoreButton();
        return;
      }

      if (!document.querySelector("#gopay-helper-panel")) {
        createPanel();
      }
    });

    observer.observe(document.documentElement, {
      childList: true,
      subtree: true
    });

    setInterval(() => {
      if (!document.body) return;

      if (minimized) {
        showRestoreButton();
        return;
      }

      if (!document.querySelector("#gopay-helper-panel")) {
        createPanel();
      }
    }, 1000);

    setTimeout(createPanel, 500);
    setTimeout(createPanel, 1500);
    setTimeout(createPanel, 3000);
    setTimeout(() => autoFill({ selectCountry: false, quiet: true }), 1000);
  }

  boot();
})();
