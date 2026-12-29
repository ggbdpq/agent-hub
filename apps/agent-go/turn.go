package main

import (
	"context"
	"errors"
	"maps"
	"strings"
	"unicode/utf8"
)

const maxModels = 8
const maxTools = 6

type sendError struct{ error }

var limit = errors.New("本轮推理步数超出上限，请换个说法再试")
var labels = map[string]string{"search_evidence": "检索顾客画像与历史记录…", "search_catalog": "查询在售花材与价格…", "present_recommendation": "整理推荐方案…"}

func run(ctx context.Context, history []message, ask model, emit func(event) error) ([]message, error) {
	seq, used := 0, 0
	closed := false
	thought := func(s string, newPart bool) error {
		if closed {
			return nil
		}
		if newPart {
			seq++
		}
		return emit(event{"type": "thought", "seq": seq, "text": s, "final": false})
	}
	closeThought := func() error {
		if closed {
			return nil
		}
		closed = true
		if seq == 0 {
			return nil
		}
		return emit(event{"type": "thought", "seq": seq, "text": "", "final": true})
	}
	turn := turn{emit: func(e event) error {
		if err := closeThought(); err != nil {
			return err
		}
		return emit(e)
	}}
	for range maxModels {
		reply := message{Role: "assistant"}
		reasoning, holding := false, true
		var held strings.Builder
		token := func(text string) error {
			if text == "" {
				return nil
			}
			if err := closeThought(); err != nil {
				return err
			}
			return emit(event{"type": "token", "text": text})
		}
		err := ask(ctx, history, func(d delta) error {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if d.Reason != "" {
				if err := thought(d.Reason, !reasoning); err != nil {
					return err
				}
				reasoning = true
			}
			for _, part := range d.Calls {
				if held.Len() > 0 {
					if err := thought(held.String(), true); err != nil {
						return err
					}
					held.Reset()
				}
				if part.Index < 0 || part.Index > len(reply.Calls) {
					return invalid
				}
				if part.Index == len(reply.Calls) {
					if used+len(reply.Calls) >= maxTools {
						return limit
					}
					reply.Calls = append(reply.Calls, fragment{Type: "function"})
				}
				c := &reply.Calls[part.Index]
				c.ID += part.ID
				if part.Function.Name != "" {
					c.Function.Name += part.Function.Name
					label := labels[c.Function.Name]
					if label == "" {
						label = "调用工具 " + c.Function.Name + "…"
					}
					if err := thought(label, true); err != nil {
						return err
					}
				}
				c.Function.Arguments += part.Function.Arguments
			}
			if d.Content == "" || len(reply.Calls) > 0 {
				return nil
			}
			reply.Content += d.Content
			if !holding {
				return token(d.Content)
			}
			held.WriteString(d.Content)
			if utf8.RuneCountInString(held.String()) <= 24 {
				return nil
			}
			holding = false
			err := token(held.String())
			held.Reset()
			return err
		})
		if err != nil {
			return nil, err
		}
		history = append(history, reply)
		if len(reply.Calls) == 0 {
			if err := token(held.String()); err != nil {
				return nil, err
			}
			return history, closeThought()
		}
		// 同一次模型调用里的工具只能看到调用前已完成的检索。
		before := turn
		before.items = maps.Clone(turn.items)
		before.sources = maps.Clone(turn.sources)
		for _, call := range reply.Calls {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			used++
			name := call.Function.Name
			target := &turn
			if name == "present_recommendation" {
				target = &before
			}
			result, err := target.tool(name, call.Function.Arguments)
			if err != nil {
				if ctx.Err() != nil {
					return nil, ctx.Err()
				}
				var streamErr sendError
				if errors.As(err, &streamErr) {
					return nil, streamErr.error
				}
				result = err.Error()
				if err := thought("校验未通过，重新检索后再推荐…", true); err != nil {
					return nil, err
				}
			}
			if before.presented {
				turn.presented = true
			}
			history = append(history, message{Role: "tool", Name: name, CallID: call.ID, Content: result, Failed: err != nil})
		}
	}
	return nil, limit
}
