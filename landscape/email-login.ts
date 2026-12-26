import { request, WorkspaceError } from "./workspace-client.ts";

// Keep the challenge in the drawer that requested it. Neither the mailbox nor
// the code belongs in history, storage or the shareable project URL.
export function mountEmailLogin(host: HTMLElement, onSuccess: () => void) {
  host.innerHTML = `<form class="wp-stack">
    <label>Email address<input name="email" type="email" autocomplete="email" autocapitalize="none" spellcheck="false" maxlength="254" placeholder="you@example.com" required></label>
    <div data-verification hidden>
      <div class="wp-stack">
        <p class="wp-fine">If you’re invited, check your inbox for a code from Landform Planner. For a shared or former address, check your personal invitation inbox. The code expires in 10 minutes.</p>
        <label>Sign-in code<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{8}" maxlength="8" placeholder="8 digits" disabled required></label>
      </div>
    </div>
    <p class="wp-warning" role="alert" hidden></p>
    <button class="wp-primary wp-wide" type="submit">Email me a code</button>
    <div data-restart hidden><button class="wp-link" type="button">Start over</button></div>
  </form>`;
  const form = host.querySelector("form")!;
  const email = form.querySelector<HTMLInputElement>("[name=email]")!;
  const code = form.querySelector<HTMLInputElement>("[name=code]")!;
  const verification = form.querySelector<HTMLElement>("[data-verification]")!;
  const restart = form.querySelector<HTMLElement>("[data-restart]")!;
  const submit = form.querySelector<HTMLButtonElement>("[type=submit]")!;
  const back = form.querySelector<HTMLButtonElement>("[type=button]")!;
  const notice = form.querySelector<HTMLElement>("[role=alert]")!;
  let challenge = "";
  function step() {
    email.readOnly = !!challenge;
    verification.hidden = restart.hidden = code.disabled = !challenge;
    submit.textContent = challenge ? "Sign in" : "Email me a code";
  }
  back.onclick = () => {
    challenge = code.value = "";
    notice.hidden = true;
    step();
    email.focus();
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (submit.disabled) return;
    notice.hidden = true;
    email.readOnly = code.readOnly = submit.disabled = back.disabled = true;
    submit.textContent = challenge ? "Checking code…" : "Requesting code…";
    try {
      if (!challenge) {
        const result = await request<{ challenge: string }>("/email/start", "POST", { email: email.value });
        if (!result.challenge) throw new Error();
        challenge = result.challenge;
        step();
        code.focus();
      } else {
        const result = await request<{ signedIn: boolean }>("/email/verify", "POST", {
          email: email.value,
          code: code.value,
          challenge,
        });
        if (result.signedIn !== true) throw new Error();
        code.value = "";
        onSuccess();
      }
    } catch (error) {
      notice.textContent =
        error instanceof WorkspaceError
          ? error.message
          : "Couldn’t reach Landform. Check your connection and try again.";
      notice.hidden = false;
      if (challenge) code.select();
    } finally {
      submit.disabled = back.disabled = code.readOnly = false;
      step();
    }
  };
}
