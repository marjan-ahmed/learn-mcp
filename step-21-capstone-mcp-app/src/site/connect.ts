import { MCP_URL } from "../auth/layout";

// Connecting Slate, on the home page and in the guide. The switch is radio
// buttons and CSS, and the address can be selected by hand, so all of it works
// without JavaScript. The script only adds the Copy button.

const steps = (...lines: string[]) => `<ol class="steps">${lines.map((l) => `<li>${l}</li>`).join("")}</ol>`;

export const connect = (mcpUrl = MCP_URL) => `<div class="con">
  <fieldset class="seg"><legend class="sr">Which app do you use?</legend><div>
    <label><input type="radio" name="app" class="on-claude" checked><span>Claude</span></label>
    <label><input type="radio" name="app" class="on-chatgpt"><span>ChatGPT</span></label>
  </div></fieldset>
  <div class="addr">
    <code tabindex="0" aria-label="Slate's address: ${mcpUrl}">${mcpUrl}</code>
    <button type="button" class="primary" data-copy hidden>Copy address</button>
    <p class="soft" role="status">This is Slate's address. You paste it once</p>
  </div>
  <div class="way claude"><h3>In Claude</h3>
    ${steps("Open Settings, then Connectors, and choose Add custom connector", "Paste the address and press Add", "Sign in to Slate and press Allow")}
    <p class="soft">Works on a free Claude account. Claude is for people 18 or older.</p>
  </div>
  <div class="way chatgpt"><h3>In ChatGPT</h3>
    ${steps("On the ChatGPT website, open Plugins, press plus, then Add custom MCP server", "Paste the address and choose OAuth", "Sign in to Slate and press Allow")}
    <p class="soft">Needs a ChatGPT plan that allows custom servers. Set it up on the website, not in the phone app.</p>
  </div>
</div>`;

export const COPY_SCRIPT = `
  const copy = document.querySelector("[data-copy]");
  if (copy) {
    const address = copy.parentElement.querySelector("code");
    const status = copy.parentElement.querySelector("[role=status]");
    const hint = status.textContent;
    let timer;
    copy.hidden = false;
    copy.addEventListener("click", async () => {
      clearTimeout(timer);
      try {
        await navigator.clipboard.writeText(address.textContent);
        copy.textContent = "Copied";
        status.textContent = "Copied. Now paste it in your app";
      } catch {
        getSelection().selectAllChildren(address);
        status.textContent = "Couldn't copy. The address is selected, so copy it by hand";
      }
      timer = setTimeout(() => { copy.textContent = "Copy address"; status.textContent = hint; }, 4000);
    });
  }
`;
