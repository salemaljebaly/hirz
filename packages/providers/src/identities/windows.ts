import type { ConnectionSettings } from "@hirz/contracts";
import { rotating } from "../credentials";
import { ask, basic, type Fetch, ProviderError, slashless, soon, trusting } from "../http";
import { named } from "../sync";

const title = "Windows";
const shell = "http://schemas.microsoft.com/wbem/wsman/1/windows/shell";
const safe = (text: string) => text.replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`);
/** WS-Management: a shell is opened, a command runs in it, and its output is fetched until it is done. */
export function windowsConnection({ url, user, password, ca }: ConnectionSettings<"winrm">, send: Fetch) {
  const call = trusting(send, ca);
  const address = `${slashless(url)}/wsman`;
  const post = (action: string, body: string, id = "", options = "") =>
    ask(
      title,
      () =>
        call(address, {
          method: "POST",
          headers: { ...basic(user, password), "content-type": "application/soap+xml;charset=UTF-8" },
          signal: soon(60),
          body: `<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:a="http://schemas.xmlsoap.org/ws/2004/08/addressing" xmlns:w="http://schemas.dmtf.org/wbem/wsman/1/wsman.xsd" xmlns:p="http://schemas.microsoft.com/wbem/wsman/1/wsman.xsd" xmlns:r="${shell}"><s:Header><a:To>${safe(address)}</a:To><w:ResourceURI s:mustUnderstand="true">${shell}/cmd</w:ResourceURI><a:ReplyTo><a:Address s:mustUnderstand="true">http://schemas.xmlsoap.org/ws/2004/08/addressing/role/anonymous</a:Address></a:ReplyTo><a:Action s:mustUnderstand="true">${action}</a:Action><w:MaxEnvelopeSize s:mustUnderstand="true">153600</w:MaxEnvelopeSize><a:MessageID>uuid:${crypto.randomUUID()}</a:MessageID><w:Locale xml:lang="en-US" s:mustUnderstand="false"/><p:DataLocale xml:lang="en-US" s:mustUnderstand="false"/><w:OperationTimeout>PT50S</w:OperationTimeout>${id && `<w:SelectorSet><w:Selector Name="ShellId">${safe(id)}</w:Selector></w:SelectorSet>`}${options}</s:Header><s:Body>${body}</s:Body></s:Envelope>`,
        }),
      (response) => response.text(),
    );
  const found = (xml: string, pattern: RegExp) => {
    const value = pattern.exec(xml)?.[1];
    if (value) return value;
    throw new ProviderError(title, 0, "no_answer", `${title} answered with something that cannot be read.`);
  };
  /** A script. What is secret goes in through its input. */
  async function run(script: string, input: string[] = []) {
    const transfer = "http://schemas.xmlsoap.org/ws/2004/09/transfer";
    const open = await post(
      `${transfer}/Create`,
      "<r:Shell><r:InputStreams>stdin</r:InputStreams><r:OutputStreams>stdout stderr</r:OutputStreams></r:Shell>",
      "",
      '<w:OptionSet><w:Option Name="WINRS_NOPROFILE">TRUE</w:Option><w:Option Name="WINRS_CODEPAGE">65001</w:Option></w:OptionSet>',
    );
    const id = found(open, /ShellId[^>]*>([^<]+)</);
    try {
      const text = `$ProgressPreference='SilentlyContinue';$ErrorActionPreference='Stop';try{${script}}catch{[Console]::Error.Write($_.Exception.Message);exit 1}`;
      const encoded = Buffer.from(text, "utf16le").toString("base64");
      const command = found(
        await post(
          `${shell}/Command`,
          `<r:CommandLine><r:Command>powershell.exe -NoProfile -NonInteractive -EncodedCommand ${encoded}</r:Command></r:CommandLine>`,
          id,
          '<w:OptionSet><w:Option Name="WINRS_CONSOLEMODE_STDIN">FALSE</w:Option></w:OptionSet>',
        ),
        /CommandId>([^<]+)</,
      );
      if (input.length) {
        const lines = Buffer.from(`${input.join("\r\n")}\r\n`).toString("base64");
        await post(
          `${shell}/Send`,
          `<r:Send><r:Stream Name="stdin" CommandId="${safe(command)}" End="true">${lines}</r:Stream></r:Send>`,
          id,
        );
      }
      let [out, bad] = ["", ""];
      for (let i = 0; i < 20; i++) {
        const xml = await post(
          `${shell}/Receive`,
          `<r:Receive><r:DesiredStream CommandId="${safe(command)}">stdout stderr</r:DesiredStream></r:Receive>`,
          id,
        );
        for (const [, name, piece = ""] of xml.matchAll(/<\w+:Stream Name="(stdout|stderr)"[^>]*>([^<]*)</g))
          if (name === "stdout") out += Buffer.from(piece, "base64");
          else bad += Buffer.from(piece, "base64");
        if (!/CommandState\/Done/.test(xml)) continue;
        if (Number(/ExitCode>(\d+)</.exec(xml)?.[1] ?? 0) === 0) return out.trim();
        for (const secret of input) bad = bad.replaceAll(secret, "•••");
        throw new ProviderError(title, 400, "refused", `${title} refused: ${bad.trim().slice(0, 300)}`);
      }
      throw new ProviderError(title, 0, "no_answer", `${title} did not finish in time.`);
    } finally {
      await post(`${transfer}/Delete`, "", id).catch(() => undefined);
    }
  }
  /** What stands in the store of the computer. The keys are not asked for. */
  async function certificates() {
    const out = await run(
      "Get-ChildItem Cert:\\LocalMachine -Recurse | Where-Object { $_.HasPrivateKey } | ForEach-Object { $_.PSParentPath.Split('\\')[-1] + '/' + $_.Thumbprint + ' ' + [Convert]::ToBase64String($_.RawData) }",
    );
    const found = out.split(/\r?\n/).flatMap((line) => {
      const [, place, data] = /^(\S+) ([A-Za-z0-9+/=]+)$/.exec(line.trim()) ?? [];
      const lines = data?.match(/.{1,64}/g)?.join("\n");
      return place && lines
        ? [{ place, pems: [`-----BEGIN CERTIFICATE-----\n${lines}\n-----END CERTIFICATE-----`] }]
        : [];
    });
    return { found };
  }
  return { run, certificates, check: () => run("[Environment]::MachineName + '\\' + [Environment]::UserName") };
}
export type Windows = ReturnType<typeof windowsConnection>;

const read = "$n=[Console]::In.ReadLine();$p=[Console]::In.ReadLine();";
export const windowsRotation = rotating<Windows, "windows-local-account">("windows-local-account", {
  rotor: ({ run }) => ({
    how: "turns",
    set: (account, password) =>
      run(`${read}Set-LocalUser -Name $n -Password (ConvertTo-SecureString $p -AsPlainText -Force)`, [
        account,
        password,
      ]),
    async check(account, password) {
      const script = `${read}Add-Type -AssemblyName System.DirectoryServices.AccountManagement;[DirectoryServices.AccountManagement.PrincipalContext]::new('Machine').ValidateCredentials($n,$p)`;
      if (!/true/i.test(await run(script, [account, password])))
        throw new ProviderError(title, 401, "wrong_password", `${title} does not accept the user or the password.`);
    },
    fields: (username, password) => ({ username, password }),
  }),
  choices: {
    accounts: async ({ run }) => {
      const out = await run("(Get-LocalUser | Where-Object { $_.Enabled -and $_.Name -ne $env:USERNAME }).Name");
      return named(out.split(/\r?\n/));
    },
  },
});
