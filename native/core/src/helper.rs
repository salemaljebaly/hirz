use std::{
    env,
    fmt::{Display, Formatter},
    io::{BufRead, BufReader, Write},
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
};

use crate::key::{Hash, Key, from_hex, to_hex};

#[derive(Debug, Clone)]
pub struct Problem {
    /// The word that the server or the command line has for it, such as `approval_needed`.
    pub code: String,
    pub words: String,
}
impl Display for Problem {
    fn fmt(&self, to: &mut Formatter<'_>) -> std::fmt::Result {
        write!(to, "Hirz: {}", self.words)
    }
}
impl Problem {
    fn new(words: impl Into<String>) -> Self {
        Problem { code: "failed".into(), words: words.into() }
    }
    /// The programs that load us show a number at most. The words go to where their own errors go.
    pub fn tell(&self) {
        eprintln!("{self}");
    }
}
impl From<std::io::Error> for Problem {
    fn from(error: std::io::Error) -> Self {
        Problem::new(format!("The command line stopped answering ({error})."))
    }
}

/// `hirz sign serve`, which does everything that needs the network.
pub struct Helper {
    child: Child,
    to: Option<ChildStdin>,
    from: BufReader<ChildStdout>,
}
impl Helper {
    /// `HIRZ_CLI` says where the command line is. Without it `hirz` is looked for as a shell does it.
    pub fn start() -> Result<Self, Problem> {
        let program = env::var_os("HIRZ_CLI").filter(|path| !path.is_empty()).unwrap_or_else(|| "hirz".into());
        let mut child = Command::new(&program)
            .args(["sign", "serve"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .map_err(|error| {
                let program = program.to_string_lossy();
                Problem::new(format!("{program} could not be started ({error}). Install it, or set HIRZ_CLI."))
            })?;
        let (to, from) = (child.stdin.take(), child.stdout.take());
        let from = BufReader::new(from.ok_or_else(|| Problem::new("The command line has no output."))?);
        Ok(Helper { child, to, from })
    }
    fn send(&mut self, line: &str) -> Result<(), Problem> {
        let to = self.to.as_mut().ok_or_else(|| Problem::new("The command line is gone."))?;
        to.write_all(line.as_bytes())?;
        Ok(to.flush()?)
    }
    /// One line, cut into its cells. Whatever went wrong comes as a line of its own.
    fn hear(&mut self) -> Result<Vec<String>, Problem> {
        let mut line = String::new();
        if self.from.read_line(&mut line)? == 0 {
            return Err(Problem::new("The command line ended. `hirz whoami` shows whether you are signed in."));
        }
        let cells: Vec<String> = line.trim_end_matches(['\r', '\n']).split('\t').map(String::from).collect();
        match cells.as_slice() {
            [word, code, words] if word == "problem" => Err(Problem { code: code.clone(), words: words.clone() }),
            _ => Ok(cells),
        }
    }
    pub fn keys(&mut self) -> Result<Vec<Key>, Problem> {
        self.send("keys\n")?;
        let mut keys = Vec::new();
        loop {
            let cells = self.hear()?;
            let cells: Vec<&str> = cells.iter().map(String::as_str).collect();
            match cells.split_first() {
                Some((&"key", about)) => keys.extend(Key::read(about)),
                Some((&"done", _)) => return Ok(keys),
                _ => return Err(Problem::new("The command line said something unknown. Is it an older version?")),
            }
        }
    }
    /// With a hash the bytes are what it made of the message. Without one they are the message.
    pub fn sign(&mut self, key: &Key, hash: Option<Hash>, bytes: &[u8]) -> Result<Vec<u8>, Problem> {
        let Key { id, algorithm, version, .. } = key;
        let hash = hash.map_or("-", Hash::name);
        self.send(&format!("sign\t{id}\t{algorithm}\t{version}\t{hash}\t{}\n", to_hex(bytes)))?;
        match self.hear()?.as_slice() {
            [word, made] if word == "signature" => from_hex(made),
            _ => None,
        }
        .filter(|made| made.len() == key.signature_size())
        .ok_or_else(|| Problem::new("The command line answered with something that is no signature."))
    }
}
impl Drop for Helper {
    fn drop(&mut self) {
        // Its input ends, and so does it.
        self.to = None;
        let _ = self.child.wait();
    }
}
