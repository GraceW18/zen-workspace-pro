import { createFileRoute } from "@tanstack/react-router";
export const Route = createFileRoute("/terms")({ component: Page });

function Page() {
  return <main className="mx-auto max-w-2xl space-y-5 px-6 py-16 leading-relaxed">
    <a href="/" className="underline">Zhuoton</a>
    <h1 className="text-3xl">Terms of use</h1>
    <section><h2 className="mb-1 text-xl">Using Zhuoton</h2><p>Zhuoton helps you plan tasks, run focus sessions and limit distracting websites. Use it only with accounts, devices and calendars you are authorized to manage. Keep your login details private.</p></section>
    <section><h2 className="mb-1 text-xl">Your content</h2><p>You retain your rights to your notes, tasks and other content. You permit Zhuoton to process it to provide the features you choose. Back up important work before clearing browser data or removing the extension.</p></section>
    <section><h2 className="mb-1 text-xl">Calendar and blocking</h2><p>Connecting Google Calendar is optional. Scheduling tasks can create or change real calendar events. Review the selected calendar before syncing. Blocking depends on Chrome permissions and the extension remaining active. It cannot guarantee uninterrupted focus.</p></section>
    <section><h2 className="mb-1 text-xl">Acceptable use</h2><p>Do not disrupt the service, misuse other people’s data or interfere with access controls. Access may be restricted to prevent abuse.</p></section>
    <section><h2 className="mb-1 text-xl">Availability</h2><p>Features may change or become unavailable. The service is provided as available, subject to rights that applicable law protects. You can stop using it and disconnect Google at any time.</p></section>
    <a className="underline" href="/privacy">Privacy policy</a>
  </main>;
}
