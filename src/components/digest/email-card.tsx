"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { saveEmailDigest, sendMonthEndEmailNow } from "@/actions/digest";

/**
 * Month-end email card (Settings). The recipient + switch live in
 * app_settings; the Resend key and sender are env vars, so this card only
 * reports whether the server can actually deliver.
 */
export function EmailDigestCard({
  emailTo,
  enabled: initialEnabled,
  fallbackTo,
  ready,
}: {
  emailTo: string | null;
  enabled: boolean;
  /** BACKUP_EMAIL_TO — used when no address is saved here. */
  fallbackTo: string | null;
  /** RESEND_API_KEY + BACKUP_EMAIL_FROM are present on the server. */
  ready: boolean;
}) {
  const router = useRouter();
  const [email, setEmail] = useState(emailTo ?? "");
  const [enabled, setEnabled] = useState(initialEnabled);
  const [busy, setBusy] = useState<string | null>(null);

  const recipient = emailTo || fallbackTo;

  async function save(next: { email: string; enabled: boolean }) {
    setBusy("save");
    const res = await saveEmailDigest(next);
    setBusy(null);
    if (res.ok) {
      toast.success("Email settings saved");
      router.refresh();
    } else {
      toast.error(res.error ?? "Could not save settings");
    }
  }

  async function sendNow() {
    setBusy("send");
    const res = await sendMonthEndEmailNow();
    setBusy(null);
    if (res.ok) {
      toast.success(`Email sent to ${res.to} · ${res.rows} ${res.rows === 1 ? "entry" : "entries"}`);
      router.refresh();
    } else {
      toast.error(res.error ?? "Could not send the email");
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3 rounded-lg border p-3">
        <div className="space-y-0.5">
          <Label htmlFor="email-auto" className="text-sm font-medium">
            Send the month-end email
          </Label>
          <p className="text-xs text-muted-foreground">
            On the last day of the month, at 10 PM, an email with the month&apos;s total, by-tag and
            top-category highlights goes out. The full list is attached as a CSV.
          </p>
        </div>
        <Switch
          id="email-auto"
          checked={enabled}
          disabled={busy !== null}
          onCheckedChange={(next) => {
            setEnabled(next);
            void (async () => {
              setBusy("toggle");
              const res = await saveEmailDigest({ email: email || recipient || "", enabled: next });
              setBusy(null);
              if (!res.ok) {
                setEnabled(!next);
                toast.error(res.error ?? "Could not save setting");
              } else {
                toast.success(next ? "Month-end email on" : "Month-end email off");
                router.refresh();
              }
            })();
          }}
        />
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1">
          <Label htmlFor="email-to" className="text-xs text-muted-foreground">
            Email address (recipient)
          </Label>
          <Input
            id="email-to"
            type="email"
            inputMode="email"
            placeholder="family@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-64"
          />
        </div>
        <Button onClick={() => void save({ email, enabled })} disabled={busy !== null} className="gap-1.5">
          {busy === "save" ? <Loader2 className="size-4 animate-spin" /> : <Mail className="size-4" />}
          Save email
        </Button>
      </div>

      <p className="text-xs text-muted-foreground">
        {recipient ? (
          <>
            Sends to: <span className="font-medium text-foreground">{recipient}</span>
            {!emailTo && fallbackTo ? " (from BACKUP_EMAIL_TO — save an address above to override)" : ""}
          </>
        ) : (
          "No address yet — enter one above."
        )}
        {" · "}
        {ready
          ? "Email sending: connected (Resend env vars)"
          : "Email sending: not set up — set RESEND_API_KEY + BACKUP_EMAIL_FROM on the server"}
      </p>

      <div className="flex flex-wrap items-center gap-2 border-t pt-3">
        <span className="text-xs text-muted-foreground">Send last month&apos;s email now</span>
        <Button variant="outline" size="sm" onClick={() => void sendNow()} disabled={busy !== null} className="gap-1.5">
          {busy === "send" ? <Loader2 className="size-3.5 animate-spin" /> : <Mail className="size-3.5" />}
          Send now
        </Button>
      </div>
    </div>
  );
}
