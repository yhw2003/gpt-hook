// ==UserScript==
// @name         ChatGPT Plus Hosted Checkout Link
// @namespace    https://chatgpt.com/
// @version      0.1.0
// @description  Generate a ChatGPT Plus hosted checkout link with DE/EUR billing so the Stripe-hosted page can expose PayPal when the account/session is eligible.
// @author       local
// @match        https://chatgpt.com/*
// @match        https://chat.openai.com/*
// @run-at       document-idle
// @grant        GM_registerMenuCommand
// ==/UserScript==

(function () {
  "use strict";

  const CHECKOUT_ENDPOINT = "https://chatgpt.com/backend-api/payments/checkout";
  const PROMO_CAMPAIGN_ID = "plus-1-month-free";

  async function fetchSession() {
    const response = await fetch("/api/auth/session", { credentials: "include" });
    const session = await response.json();
    if (!session.accessToken) {
      throw new Error("无法获取 ChatGPT accessToken，请确认当前页面已登录。");
    }
    return session;
  }

  async function generatePlusHostedCheckoutUrl() {
    console.log("[plus-hosted-checkout] fetching ChatGPT session");
    const session = await fetchSession();

    const payload = {
      entry_point: "ALL_PLANS_PRICING_MODAL",
      plan_name: "chatgptplusplan",
      billing_details: {
       country: "ID",
    currency: "IDR"
      },
      cancel_url: "https://chatgpt.com/#pricing",
      promo_campaign: {
        promo_campaign_id: PROMO_CAMPAIGN_ID,
        is_coupon_from_query_param: false,
      },
      checkout_ui_mode: "hosted",
    };

    const response = await fetch(CHECKOUT_ENDPOINT, {
      method: "POST",
      credentials: "include",
      headers: {
        Authorization: `Bearer ${session.accessToken}`,
        "Content-Type": "application/json",
        "OAI-Language": "zh-CN",
      },
      body: JSON.stringify(payload),
    });

    const data = await response.json().catch(() => ({}));
    const checkoutUrl = data.url || data.checkout_url || data.redirect_url;
    if (!response.ok || !checkoutUrl) {
      console.error("[plus-hosted-checkout] checkout creation failed", {
        status: response.status,
        data,
      });
      throw new Error(`生成 hosted checkout 链接失败，HTTP ${response.status}`);
    }

    console.clear();
    console.log("%c成功生成 Plus hosted 支付长链接：", "color:#10a37f;font-size:20px;font-weight:bold;");
    console.log(checkoutUrl);
    window.open(checkoutUrl, "_blank", "noopener,noreferrer");
    return checkoutUrl;
  }

  function registerMenu() {
    const label = "生成 ChatGPT Plus hosted checkout 链接";
    if (typeof GM_registerMenuCommand === "function") {
      GM_registerMenuCommand(label, () => {
        generatePlusHostedCheckoutUrl().catch((error) => {
          console.error("[plus-hosted-checkout]", error);
          alert(error.message || String(error));
        });
      });
    }
  }

  window.generatePlusHostedCheckoutUrl = generatePlusHostedCheckoutUrl;
  registerMenu();
})();