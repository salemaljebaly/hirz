// Lets the shared behaviour tests use this SDK: one JSON command per line, one answer per line.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"sync"
	"time"

	hirz "github.com/salemaljebaly/hirz/sdks/go"
)

type command struct {
	Do, URL, Token, Project, Environment, Name, Message, Method, Path string
	RefreshSeconds, StaleSeconds                                      float64
	Times                                                             int
	Values                                                            map[string]string
	Names                                                             []string
	Body                                                              any
}

var (
	client  *hirz.Client
	mu      sync.Mutex
	changes = [][]string{}
)

func seconds(n float64) time.Duration {
	if n == 0 {
		return -1
	}
	return time.Duration(n * float64(time.Second))
}

func do(it command) (answer map[string]any, err error) {
	ctx := context.Background()
	answer = map[string]any{}
	switch it.Do {
	case "open":
		client, err = hirz.New(hirz.Options{URL: it.URL, Token: it.Token, Project: it.Project, Environment: it.Environment, Refresh: seconds(it.RefreshSeconds), Stale: seconds(it.StaleSeconds)})
	case "get":
		answer["value"], err = client.Get(ctx, it.Name)
	case "many":
		values := make([]string, it.Times)
		var group sync.WaitGroup
		for i := range values {
			group.Go(func() { values[i], _ = client.Get(ctx, it.Name) })
		}
		group.Wait()
		answer["values"] = values
	case "all":
		answer["values"], err = client.All(ctx)
	case "set":
		err = client.Set(ctx, it.Values, it.Message)
	case "delete":
		err = client.Delete(ctx, it.Names, "")
	case "listen":
		client.OnChange(func(names []string) {
			mu.Lock()
			defer mu.Unlock()
			changes = append(changes, names)
		})
	case "changes":
		mu.Lock()
		defer mu.Unlock()
		answer["changes"] = append([][]string{}, changes...)
	case "show":
		answer["text"] = fmt.Sprintf("%s %v %+v %#v", client, client, client, client)
	case "call":
		var got any
		err = client.Call(ctx, it.Method, it.Path, it.Body, &got)
		answer["answer"] = got
	case "close":
		client.Close()
	}
	return answer, err
}

func main() {
	lines := bufio.NewScanner(os.Stdin)
	for lines.Scan() {
		var it command
		_ = json.Unmarshal(lines.Bytes(), &it)
		answer, err := do(it)
		if err != nil {
			problem := map[string]any{"status": 0, "code": "wrong_use", "message": err.Error()}
			var known *hirz.Error
			if errors.As(err, &known) {
				problem["status"], problem["code"] = known.Status, known.Code
			}
			answer = map[string]any{"error": problem}
		}
		text, _ := json.Marshal(answer)
		fmt.Println(string(text))
	}
}
