// Public privacy policy. Health Connect (Android) links here from its
// permission sheet — see health_connect_privacy_policy_url in
// android/app/src/main/res/values/strings.xml — so it must stay reachable
// without signing in.
export const metadata = { title: 'Privacy Policy — VitalMind' }

export default function PrivacyPage() {
  return (
    <main className="max-w-2xl mx-auto p-6 text-warm-800 space-y-4 text-sm leading-relaxed">
      <h1 className="text-2xl font-bold text-warm-900">Privacy Policy</h1>

      <h2 className="text-lg font-semibold pt-2">Health data</h2>
      <p>
        With your permission, the VitalMind app reads steps, walking distance, active calories,
        sleep, heart rate and weight from Health Connect (Android) or Apple Health (iOS). VitalMind
        only reads this data — it never writes to or deletes anything in your health store.
      </p>
      <p>
        Daily totals are saved to your private VitalMind account so you can see trends, get a
        wellness score, and let the AI companion personalise its suggestions. Only you can access
        them. They are never sold, shared with advertisers, or used for anything other than
        showing you your own wellness insights.
      </p>

      <h2 className="text-lg font-semibold pt-2">Step &amp; activity tracking (Android, optional)</h2>
      <p>
        If you turn on &ldquo;Step &amp; activity tracking&rdquo;, VitalMind counts your steps with your phone&apos;s
        built-in step sensor (the &ldquo;Physical activity&rdquo; permission), in the background, and shows
        today&apos;s count in a notification. It does not use your location for this. Step counts are kept on
        your phone in 15-minute totals; daily totals, steps per hour, active minutes and estimated distance
        and calories are saved to your account.
      </p>

      <h2 className="text-lg font-semibold pt-2">Screen time &amp; sleep (Android, optional)</h2>
      <p>
        If you turn on &ldquo;Screen time &amp; sleep&rdquo; and grant Usage access, VitalMind reads when your screen
        turned on and off, how often you unlocked your phone, and how long each app was open, to estimate
        sleep and show your screen-time patterns. It never reads what you do inside apps, your messages,
        notifications or any content. Only daily totals are saved: screen time, unlocks, late-night use,
        and the names, categories and minutes of your most-used apps.
      </p>

      <h2 className="text-lg font-semibold pt-2">AI features</h2>
      <p>
        Messages you send to the AI companion, along with a short summary of your recent wellness
        data, are sent to our AI provider to generate a reply. They are not used to train models.
      </p>

      <h2 className="text-lg font-semibold pt-2">Your control</h2>
      <p>
        You can revoke health or usage access at any time from your phone&apos;s settings, and
        delete your account data by contacting us from within the app.
      </p>
    </main>
  )
}
