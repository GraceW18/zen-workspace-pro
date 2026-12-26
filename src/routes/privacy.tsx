import { createFileRoute } from "@tanstack/react-router";
export const Route = createFileRoute("/privacy")({ component: Page });

function Page() {
  return <main className="mx-auto max-w-2xl space-y-5 px-6 py-16 leading-relaxed">
    <a href="/" className="underline">Zhuoton</a>
    <h1 className="text-3xl">Privacy policy</h1>
    <section><h2 className="mb-1 text-xl">Account and device data</h2><p>Zhuoton uses your email, display name, sign-in provider, session records and, for password accounts, a salted password hash to manage access. Cloudflare hosts the service and database. Signed-in focus history can sync to the server. Tasks, notes, settings and cached calendar entries use browser storage. Guest data can remain on this device.</p></section>
    <section><h2 className="mb-1 text-xl">Website blocking</h2><p>The Chrome extension uses site access to match navigations against enabled domains and redirect matching tabs. It stores your list and timer state locally. The blocker does not need to send your browsing history to Zhuoton servers.</p></section>
    <section><h2 className="mb-1 text-xl">Google Calendar</h2><p>When you connect Google, Zhuoton uses your Google email and name to identify the account, lists calendars, reads selected event details such as title, time and location, and creates or updates events for tasks you schedule. The extension handles Google access tokens and returns results to the workspace. Google user data is used to provide these features, not for advertising or sale.</p></section>
    <section><h2 className="mb-1 text-xl">Recovery and retention</h2><p>Resend receives the recipient address and reset email to deliver password recovery links. Links expire after 15 minutes. Account records can remain on the server after you clear local data. Removing the extension and clearing site data removes local copies and can erase unsynced work.</p></section>
    <section><h2 className="mb-1 text-xl">Your controls</h2><p>Disconnect Calendar in Integrations or revoke access in your Google Account. Revocation does not delete events previously created in Google Calendar. Use the support contact in the extension listing to request help with account data.</p></section>
    <a className="underline" href="/terms">Terms of use</a>
  </main>;
}
