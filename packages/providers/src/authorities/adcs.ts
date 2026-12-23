import { ProviderError } from "../http";
import type { Windows } from "../identities/windows";
import { inside, type Orders, ordering, type Progress, type RevokeReason } from "./authority";

const title = "The Windows authority";
/** What `CertificateAuthority.Request` calls an order that has ended, in one way or the other. */
const [denied, issued, elsewhere, waiting, revoked] = [2, 3, 4, 5, 6] as const;
type Said = { id: number; state: number; says?: string; pems?: string[] };

// These objects speak numbers, so the language of the computer does not matter.
const read = "$l=@();while($null -ne ($x=[Console]::In.ReadLine())){$l+=$x};";
const answer = `$o=@{id=$r.GetRequestId();state=$d;says=[string]$r.GetDispositionMessage()};
if($d -eq ${issued} -or $d -eq ${elsewhere}){$c=New-Object Security.Cryptography.X509Certificates.X509Certificate2Collection;
$c.Import([Convert]::FromBase64String($r.GetCertificate(0x101)));$o.pems=@($c|ForEach-Object{[Convert]::ToBase64String($_.RawData)})};
ConvertTo-Json -Compress $o`;
const request = `${read}$r=New-Object -ComObject CertificateAuthority.Request;`;
const scripts = {
  order: `${request}$d=$r.Submit(0x101,$l[1],"CertificateTemplate:$($l[2])\`nhirz:$($l[3])",$l[0]);${answer}`,
  look: `${request}$d=$r.RetrievePending([int]$l[1],$l[0]);${answer}`,
  /** Everything that was asked for since then, with the words that came along. */
  find: `${read}$v=New-Object -ComObject CertificateAuthority.View;$v.OpenConnection($l[0]);$v.SetResultColumnCount(2);
$v.SetResultColumn($v.GetColumnIndex(0,'RequestID'));$v.SetResultColumn($v.GetColumnIndex(0,'Request.RequestAttributes'));
$v.SetRestriction($v.GetColumnIndex(0,'Request.SubmittedWhen'),8,0,[DateTime]::Parse($l[1],[Globalization.CultureInfo]::InvariantCulture));
$row=$v.OpenView();$found='';while($row.Next() -ne -1){$c=$row.EnumCertViewColumn();[void]$c.Next();$id=$c.GetValue(0);[void]$c.Next();
if([string]$c.GetValue(0) -match "hirz:$($l[2])"){$found=$id;break}};$found`,
  revoke: `${read}(New-Object -ComObject CertificateAuthority.Admin).RevokeCertificate($l[0],$l[1],[int]$l[2],(Get-Date).ToUniversalTime())`,
  authorities: `$c=New-Object -ComObject CertificateAuthority.Config;$i=$c.Reset(0);while($i -ne -1){$c.GetField('Config');$i=$c.Next()}`,
  templates: `${read}(New-Object -ComObject CertificateAuthority.Admin).GetCAProperty($l[0],29,0,4,0)`,
};
const numbers: Record<RevokeReason, string> = {
  unspecified: "0",
  keyCompromise: "1",
  affiliationChanged: "3",
  superseded: "4",
  cessationOfOperation: "5",
  privilegeWithdrawn: "0",
};
const lines = (text: string) => text.split(/\r?\n/).filter(Boolean);
const toPem = (data: string) =>
  `-----BEGIN CERTIFICATE-----\n${data.match(/.{1,64}/g)!.join("\n")}\n-----END CERTIFICATE-----\n`;

export const adcsOrders = ordering<Windows, "adcs">("adcs", {
  orders({ run }, { authority, template }): Orders {
    const ask = async (script: string, ...input: string[]) => {
      try {
        return await run(script, [authority, ...input]);
      } catch (error) {
        // The service for certificates does not run, or its computer cannot be reached.
        if (error instanceof ProviderError && /0x800706BA|0x800706BF|0x80070005/i.test(error.message))
          throw new ProviderError(title, 503, "unreachable", `${title} cannot be reached. ${error.message}`);
        throw error;
      }
    };
    const progress = (text: string): Progress => {
      const said: Said = JSON.parse(text);
      const reference = { id: said.id };
      if (said.pems?.length) return { state: "done", reference, pems: said.pems.map(toPem) };
      const why = said.says?.trim().slice(0, 300);
      if (said.state === waiting)
        return { state: "waiting", reference, says: "Somebody has to approve it at the Windows authority." };
      const end = { [denied]: "refused", [revoked]: "has revoked it" }[said.state] ?? "did not sign";
      return { state: "refused", problem: `${title} ${end}${why ? `: ${why}` : "."}` };
    };
    return {
      order: async ({ request, token }) => progress(await ask(scripts.order, inside(request!), template, token)),
      async find({ token, since }) {
        const from = new Date(since.getTime() - 300_000).toISOString();
        const id = Number(await ask(scripts.find, from, token));
        return id ? { state: "waiting", reference: { id }, soon: true } : undefined;
      },
      look: async (_, reference) => progress(await ask(scripts.look, String(reference.id))),
      revoke: ({ serial }, reason) => ask(scripts.revoke, serial, numbers[reason]),
    };
  },
  choices: {
    authority: async ({ run }) =>
      lines(await run(scripts.authorities)).map((value) => ({ value, label: value.split("\\").at(-1)! })),
    // Names and numbers take turns.
    template: async ({ run }, { authority }) =>
      authority
        ? lines(await run(scripts.templates, [authority])).flatMap((value, i) =>
            i % 2 ? [] : [{ value, label: value }],
          )
        : [],
  },
});
