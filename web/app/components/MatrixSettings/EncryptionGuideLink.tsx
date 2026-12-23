// Devices & Security's one link to the wiki: what encryption, the recovery key and verifying a
// device are, and what to do when one goes wrong, is the viewers' encryption page.
import { docsUrl } from "@/app/lib/setup/setupExtras";

export function EncryptionGuideLink() {
  return (
    <div className="px-3 pt-2.5">
      <a href={docsUrl("viewers/encryption-keys")} target="_blank" rel="noopener noreferrer" className="text-xs text-body-dim underline hover:text-strong" data-security-docs>
        Encryption and your recovery key ↗
      </a>
    </div>
  );
}
