//! Lets the shared behaviour tests use this SDK: one JSON command per line, one answer per line.
use hirz::{Error, Hirz, Options, Subscription};
use serde_json::{Value, json};
use std::io::{BufRead, stdin};
use std::sync::{Arc, Mutex};
use std::time::Duration;

fn text(it: &Value, name: &str) -> String {
    it[name].as_str().unwrap_or_default().into()
}

fn main() {
    let mut client: Option<Hirz> = None;
    let mut subscription: Option<Subscription> = None;
    let changes: Arc<Mutex<Vec<Vec<String>>>> = Arc::default();
    for line in stdin().lock().lines() {
        let it: Value = serde_json::from_str(&line.unwrap()).unwrap();
        let mut run = || -> Result<Value, Error> {
            if it["do"] == "open" {
                let seconds = |name: &str| Duration::from_secs_f64(it[name].as_f64().unwrap());
                client = Some(Hirz::new(Options {
                    url: Some(text(&it, "url")),
                    token: Some(text(&it, "token")),
                    project: Some(text(&it, "project")),
                    environment: Some(text(&it, "environment")),
                    refresh: seconds("refreshSeconds"),
                    stale: seconds("staleSeconds"),
                    ..Options::default()
                })?);
                return Ok(json!({}));
            }
            let client = client.as_ref().unwrap();
            Ok(match it["do"].as_str().unwrap() {
                "get" => json!({ "value": client.get(&text(&it, "name"))? }),
                "many" => {
                    let threads: Vec<_> = (0..it["times"].as_u64().unwrap())
                        .map(|_| {
                            let (client, name) = (client.clone(), text(&it, "name"));
                            std::thread::spawn(move || client.get(&name).unwrap())
                        })
                        .collect();
                    json!({ "values": threads.into_iter().map(|t| t.join().unwrap()).collect::<Vec<_>>() })
                }
                "all" => json!({ "values": client.all()? }),
                "set" => {
                    let values = it["values"].as_object().unwrap();
                    client.set(values.iter().map(|(k, v)| (k.as_str(), v.as_str().unwrap())), &text(&it, "message"))?;
                    json!({})
                }
                "delete" => {
                    let names: Vec<_> = it["names"].as_array().unwrap().iter().map(|n| n.as_str().unwrap()).collect();
                    client.delete(&names, "")?;
                    json!({})
                }
                "listen" => {
                    let changes = changes.clone();
                    subscription = Some(client.on_change(move |names| changes.lock().unwrap().push(names.to_vec())));
                    json!({})
                }
                "changes" => json!({ "changes": *changes.lock().unwrap() }),
                "show" => json!({ "text": format!("{client} {client:?} {client:#?}") }),
                "call" => json!({ "answer": client.call(&text(&it, "method"), &text(&it, "path"), it.get("body"))? }),
                "close" => {
                    client.close();
                    json!({})
                }
                _ => json!({}),
            })
        };
        let answer = run().unwrap_or_else(|e| json!({ "error": { "status": e.status, "code": e.code, "message": e.message } }));
        println!("{answer}");
    }
    drop(subscription);
}
