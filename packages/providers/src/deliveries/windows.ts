import { randomBytes, X509Certificate } from "node:crypto";
import type { Windows } from "../identities/windows";
import { named, pemsOf } from "../sync";
import { delivering, nameOf } from "./delivery";
import { type FileHost, failed, filesOn } from "./files";

// A command line has room for some thousand letters, so scripts are short, and what they need comes through the input.
const read = "$j=[Console]::In.ReadLine()|ConvertFrom-Json;";
const commandScript = `${read}try{$global:LASTEXITCODE=0;$o=& ([scriptblock]::Create($j.text))|Out-String;if($LASTEXITCODE){throw "code $LASTEXITCODE $o"};'ok'}catch{'failed '+$_.Exception.Message}`;
const [fresh, spare] = [".hirz-new", ".hirz-old"];
const scripts = {
  read: `${read}$f=$j.path;if([IO.File]::Exists($f)){if($j.how -eq 'sum'){(Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash}else{[regex]::Match([IO.File]::ReadAllText($f),'(?s)-----BEGIN CERTIFICATE-----.+?-----END CERTIFICATE-----').Value}}`,
  // The file is empty until only the right people may read it.
  write: `${read}$me=[Security.Principal.WindowsIdentity]::GetCurrent().User;
foreach($p in $j.parts){$n=$p.path+'${fresh}';[IO.File]::WriteAllBytes($n,[byte[]]@());
if($p.secret){$a=New-Object Security.AccessControl.FileSecurity;$a.SetAccessRuleProtection($true,$false);
foreach($s in 'S-1-5-32-544','S-1-5-18',$me.Value){$a.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier $s),'FullControl','Allow')))};
foreach($r in $j.readers){$a.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($r,'Read','Allow')))};
Set-Acl -LiteralPath $n -AclObject $a};[IO.File]::WriteAllBytes($n,[Convert]::FromBase64String($p.data))}`,
  // Windows gives the new file the rights of the old one, so its own ones are written once more.
  swap: `${read}foreach($f in $j.paths){$n=$f+'${fresh}';$o=$f+'${spare}';if([IO.File]::Exists($n)){if([IO.File]::Exists($f)){$a=Get-Acl -LiteralPath $n;[IO.File]::Replace($n,$f,$o);Set-Acl -LiteralPath $f -AclObject $a}else{[IO.File]::Delete($o);[IO.File]::Move($n,$f)}}}`,
  back: `${read}foreach($f in $j.paths){$o=$f+'${spare}';if([IO.File]::Exists($o)){[IO.File]::Copy($o,$f,$true)}else{[IO.File]::Delete($f)}}`,
  clean: `${read}foreach($f in $j.paths){[IO.File]::Delete($f+'${spare}')}`,

  import: `${read}$at="Cert:\\LocalMachine\\$($j.store)\\$($j.print)";if(-not(Test-Path $at)){
$c=New-Object Security.Cryptography.X509Certificates.X509Certificate2Collection;$c.Import([Convert]::FromBase64String($j.pfx),$j.password,18);
foreach($x in $c){$own=$x.HasPrivateKey;if($own){$x.FriendlyName=$j.name};$n=if($own){$j.store}else{'CA'};
$s=New-Object Security.Cryptography.X509Certificates.X509Store $n,'LocalMachine';$s.Open('ReadWrite');$s.Add($x);$s.Close()}}`,
  rights: `${read}$x=Get-Item "Cert:\\LocalMachine\\$($j.store)\\$($j.print)";
$k=[Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($x);if(-not $k){$k=[Security.Cryptography.X509Certificates.ECDsaCertificateExtensions]::GetECDsaPrivateKey($x)};
$f=Get-ChildItem "$env:ProgramData\\Microsoft\\Crypto" -Recurse -Force -Filter $k.Key.UniqueName|Select-Object -First 1;$a=Get-Acl -LiteralPath $f.FullName;
foreach($r in $j.readers){$a.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($r,'Read','Allow')))};Set-Acl -LiteralPath $f.FullName -AclObject $a`,
  bindings: `Import-Module WebAdministration;$b=@(Get-WebBinding -Name $j.site -Protocol https|Where-Object{-not $j.host -or $_.bindingInformation.EndsWith(':'+$j.host)});if(-not $b.Count){throw 'This website has no such HTTPS binding.'};`,
  shown: `$x=Get-Item "Cert:\\LocalMachine\\$s\\$t" -ErrorAction SilentlyContinue;if($x){$x.Thumbprint+' '+$x.NotAfter.ToUniversalTime().ToString('s')+'Z '+$x.Subject}elseif($t){$t}`,
  bind: "foreach($x in $b){$x.AddSslCertificate($j.print,$j.store)}",
  drop: `${read}if((netsh http show sslcert) -match $j.print){throw 'Something on this computer still uses the old certificate.'};$at="Cert:\\LocalMachine\\$($j.store)\\$($j.print)";if(Test-Path $at){Remove-Item $at -DeleteKey}`,
  sites: "Import-Module WebAdministration;(Get-Website).Name",
};
const title = "Windows";
const caller =
  ({ run }: Windows) =>
  (script: string, input: object) =>
    run(script, [JSON.stringify(input)]);
const commandOf = (call: ReturnType<typeof caller>) => async (text: string) => {
  const said = await call(commandScript, { text });
  return said.startsWith("ok") ? undefined : said.replace(/^failed /, "") || "It ended with an error.";
};

export const windowsFilesDelivery = delivering<Windows, "windows-server">("windows-server", {
  to(windows, settings) {
    const call = caller(windows);
    const path = (name: string) => `${settings.folder.replace(/\\+$/, "")}\\${name}`;
    const paths = (names: string[]) => ({ paths: names.map(path) });
    const host: FileHost = {
      ...{ title, path, command: commandOf(call) },
      async read(name, how) {
        const said = await call(scripts.read, { path: path(name), how });
        return how === "sum" ? said || undefined : pemsOf(said)[0];
      },
      write: (parts) =>
        call(scripts.write, {
          readers: settings.readers,
          parts: parts.map(({ name, data, secret }) => ({ path: path(name), data, secret })),
        }),
      swap: (names) => call(scripts.swap, paths(names)),
      back: (names) => call(scripts.back, paths(names)),
      clean: (names) => call(scripts.clean, paths(names)),
    };
    return filesOn(host, settings);
  },
});

export const windowsStoreDelivery = delivering<Windows, "windows-certificate-store">("windows-certificate-store", {
  to(windows, { store, site, host, readers, before, after }) {
    const call = caller(windows);
    const command = commandOf(call);
    const look = async (print?: unknown) => {
      const where = site
        ? `${read}${scripts.bindings}$t=$b[0].certificateHash;$s=$b[0].certificateStoreName;`
        : `${read}$t=$j.print;$s=$j.store;`;
      const said = await call(where + scripts.shown, { site, host, store, print });
      const [sha1, endsAt, ...name] = said.trim().split(" ");
      if (!sha1 || (!endsAt && !site)) return;
      return { sha1, endsAt: endsAt ? new Date(endsAt) : undefined, name: name.join(" ") || undefined };
    };
    const bind = (print: unknown) => call(`${read}${scripts.bindings}${scripts.bind}`, { site, host, store, print });
    return {
      serving: async (last) => (site || last ? look(last?.print) : undefined),
      async put(bundle) {
        const wrong = before && (await command(before));
        if (wrong) throw failed(title, "The command that runs first failed, so nothing was changed.", wrong);
        const password = randomBytes(18).toString("base64url");
        const print = new X509Certificate(bundle.certificate).fingerprint.replaceAll(":", "");
        const name = `${bundle.names[0] ?? "Hirz"} (${nameOf("Hirz", bundle)})`;
        await call(scripts.import, { store, print, name, password, pfx: await bundle.pfx(password) });
        if (readers.length) await call(scripts.rights, { store, print, readers });
        return { print };
      },
      async use({ print }) {
        const was = site ? (await look())?.sha1 : undefined;
        if (site) await bind(print);
        const wrong = after && (await command(after));
        if (!wrong) return;
        if (was && was !== print) {
          await bind(was);
          await command(after).catch(() => undefined);
        }
        throw failed(title, "The command that runs afterwards failed, so the old certificate is back.", wrong);
      },
      remove: ({ print }) => call(scripts.drop, { store, print }),
    };
  },
  choices: { site: async ({ run }) => named((await run(scripts.sites)).split(/\r?\n/)) },
});
