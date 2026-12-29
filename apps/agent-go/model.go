package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

type function struct {
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
}
type fragment struct {
	Index    int      `json:"index,omitempty"`
	ID       string   `json:"id"`
	Type     string   `json:"type"`
	Function function `json:"function"`
}
type message struct {
	Role    string     `json:"role"`
	Content string     `json:"content"`
	Name    string     `json:"name,omitempty"`
	CallID  string     `json:"tool_call_id,omitempty"`
	Calls   []fragment `json:"tool_calls,omitempty"`
	Failed  bool       `json:"-"`
}
type delta struct {
	Content string     `json:"content"`
	Reason  string     `json:"reasoning_content"`
	Calls   []fragment `json:"tool_calls"`
}
type model func(context.Context, []message, func(delta) error) error

func scripted(ctx context.Context, history []message, emit func(delta) error) error {
	done := map[string]bool{}
	var p plan
	for i := len(history) - 1; i >= 0; i-- {
		m := history[i]
		if m.Role == "user" {
			p = data.Plans[scene(m.Content)]
			break
		}
		if m.Role == "tool" && !m.Failed {
			done[m.Name] = true
		}
	}
	send := func(d delta) error {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(40 * time.Millisecond):
			return emit(d)
		}
	}
	call := func(name, args string) error {
		return send(delta{Calls: []fragment{{ID: fmt.Sprintf("call_%d_0", len(history)), Type: "function", Function: function{name, args}}}})
	}
	parts := func(text string, size int, reason bool) error {
		r := []rune(text)
		for len(r) > 0 {
			n := min(len(r), size)
			var d delta
			if reason {
				d.Reason = string(r[:n])
			} else {
				d.Content = string(r[:n])
			}
			if err := send(d); err != nil {
				return err
			}
			r = r[n:]
		}
		return nil
	}
	if !done["search_evidence"] {
		if err := parts(p.Reasoning, 12, true); err != nil {
			return err
		}
		return call("search_evidence", "{}")
	}
	if !done["search_catalog"] {
		var a struct{ Scene string }
		if err := json.Unmarshal(p.Args, &a); err != nil {
			return err
		}
		return call("search_catalog", fmt.Sprintf(`{"scene":%q}`, a.Scene))
	}
	if !done["present_recommendation"] {
		return call("present_recommendation", string(p.Args))
	}
	return parts(p.Answer, 6, false)
}

var client = &http.Client{Timeout: 60 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

type statusError int

func (s statusError) Error() string { return fmt.Sprintf("模型服务暂不可用（%d）", s) }
func upstream(url, name string) model {
	return func(ctx context.Context, history []message, emit func(delta) error) error {
		payload, err := json.Marshal(event{"model": name, "stream": true, "temperature": 0.3, "messages": history, "tools": data.Tools, "stream_options": event{"include_usage": true}})
		if err != nil {
			return err
		}
		for attempt := 0; attempt < 2; attempt++ {
			req, err := http.NewRequestWithContext(ctx, "POST", strings.TrimSuffix(url, "/")+"/chat/completions", bytes.NewReader(payload))
			if err != nil {
				return err
			}
			req.Header.Set("Content-Type", "application/json")
			resp, err := client.Do(req)
			if err != nil {
				if ctx.Err() != nil || attempt == 1 {
					return err
				}
				continue
			}
			if resp.StatusCode != 200 {
				resp.Body.Close()
				if attempt == 0 && (resp.StatusCode >= 500 || resp.StatusCode == 429) {
					continue
				}
				return statusError(resp.StatusCode)
			}
			defer resp.Body.Close()
			scanner := bufio.NewScanner(resp.Body)
			scanner.Buffer(nil, 1<<20)
			for scanner.Scan() {
				s := scanner.Text()
				if !strings.HasPrefix(s, "data:") {
					continue
				}
				raw := strings.TrimSpace(s[5:])
				if raw == "[DONE]" {
					return nil
				}
				var body struct {
					Choices []struct{ Delta delta }
					Error   json.RawMessage
				}
				if json.Unmarshal([]byte(raw), &body) != nil || body.Error != nil {
					return errors.New("模型流异常")
				}
				if len(body.Choices) > 0 {
					if err := emit(body.Choices[0].Delta); err != nil {
						return err
					}
				}
			}
			if err := scanner.Err(); err != nil {
				return err
			}
			return io.ErrUnexpectedEOF
		}
		return io.ErrUnexpectedEOF
	}
}
