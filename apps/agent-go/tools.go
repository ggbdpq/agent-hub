package main

import (
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

//go:embed data.json
var source []byte

type item struct {
	ID     string   `json:"id"`
	Name   string   `json:"name"`
	Price  int      `json:"priceFen"`
	Label  string   `json:"typeLabel"`
	Emoji  string   `json:"emoji"`
	Scenes []string `json:"scenes,omitempty"`
}

type plan struct {
	Args              json.RawMessage
	Reasoning, Answer string
}

var data struct {
	System   string
	Tools    json.RawMessage
	Catalog  []item
	Evidence []event
	Plans    map[string]plan
}

func init() {
	if err := json.Unmarshal(source, &data); err != nil {
		panic(err)
	}
}

var negative = regexp.MustCompile("不(是|想|要)?(自用|自己用|探望|慰问|送礼)")
var comfort = regexp.MustCompile("探望|慰问|看病|安慰")
var daily = regexp.MustCompile("自用|自己用|给自己|送自己")
var gift = regexp.MustCompile("送|礼物|礼盒|生日|表白|纪念")

func scene(text string) string {
	text = negative.ReplaceAllString(text, "")
	switch {
	case comfort.MatchString(text):
		return "comfort"
	case daily.MatchString(text):
		return "daily"
	case gift.MatchString(text):
		return "gift"
	default:
		return "daily"
	}
}

type event map[string]any
type turn struct {
	emit      func(event) error
	items     map[string]item
	sources   map[string]event
	presented bool
}

var invalid = errors.New("工具参数不符合契约，请修正后重试")

func (t *turn) tool(name, raw string) (string, error) {
	var fields map[string]json.RawMessage
	if json.Unmarshal([]byte(raw), &fields) != nil || fields == nil {
		return "", invalid
	}
	var lines []string
	switch name {
	case "search_evidence":
		var kinds []string
		if v, ok := fields["kinds"]; ok {
			if json.Unmarshal(v, &kinds) != nil || kinds == nil {
				return "", invalid
			}
			for _, k := range kinds {
				if k != "purchase_history" && k != "preference_survey" && k != "care_record" {
					return "", invalid
				}
			}
		}
		if t.sources == nil {
			t.sources = make(map[string]event)
		}
		for _, e := range data.Evidence {
			if len(kinds) > 0 && !slices.Contains(kinds, e["sourceKind"].(string)) {
				continue
			}
			id := e["id"].(string)
			t.sources[id] = e
			lines = append(lines, fmt.Sprintf("[%s] %s（可信度 %v）：%s", id, e["source"], e["credibility"], e["quote"]))
		}
		if len(lines) == 0 {
			return "没有相关证据", nil
		}
	case "search_catalog":
		var s string
		var price int
		if v, ok := fields["scene"]; ok && (json.Unmarshal(v, &s) != nil || data.Plans[s].Answer == "") {
			return "", invalid
		}
		if v, ok := fields["maxPriceFen"]; ok && (json.Unmarshal(v, &price) != nil || price <= 0) {
			return "", invalid
		}
		if t.items == nil {
			t.items = make(map[string]item)
		}
		for _, p := range data.Catalog {
			if (s != "" && !slices.Contains(p.Scenes, s)) || (price > 0 && p.Price > price) {
				continue
			}
			p.Scenes = nil
			t.items[p.ID] = p
			lines = append(lines, fmt.Sprintf("[%s] %s %s ¥%d", p.ID, p.Name, p.Label, (p.Price+50)/100))
		}
		if len(lines) == 0 {
			return "没有符合条件的在售商品", nil
		}
	case "present_recommendation":
		if t.presented {
			return "", errors.New("每轮只能展示一次推荐卡片，请直接用文字说明理由")
		}
		var a struct {
			Scene, Title, Reason string
			SKUIds, EvidenceIds  []string
		}
		if json.Unmarshal([]byte(raw), &a) != nil || data.Plans[a.Scene].Answer == "" || a.Title == "" || utf8.RuneCountInString(a.Title) > 30 ||
			a.Reason == "" || utf8.RuneCountInString(a.Reason) > 80 || len(a.SKUIds) < 1 || len(a.SKUIds) > 3 || len(a.EvidenceIds) == 0 {
			return "", invalid
		}
		var refs []event
		var items []item
		var names, badSKU, badEvidence []string
		for _, id := range a.EvidenceIds {
			e, ok := t.sources[id]
			if !ok {
				badEvidence = append(badEvidence, id)
				continue
			}
			refs = append(refs, event{"evidenceId": id, "label": e["source"]})
		}
		for _, id := range a.SKUIds {
			p, ok := t.items[id]
			if !ok {
				badSKU = append(badSKU, id)
				continue
			}
			items = append(items, p)
			names = append(names, p.Name)
		}
		if len(badEvidence) > 0 {
			lines = append(lines, "证据 "+strings.Join(badEvidence, "、")+" 不在本轮检索结果中，请先调用 search_evidence")
		}
		if len(badSKU) > 0 {
			lines = append(lines, "商品 "+strings.Join(badSKU, "、")+" 不在本轮查询结果中，请先调用 search_catalog")
		}
		if len(lines) > 0 {
			return "", errors.New(strings.Join(lines, "；"))
		}
		payload := event{"scene": a.Scene, "title": a.Title, "reason": a.Reason, "items": items, "evidenceRefs": refs}
		if err := t.emit(event{"type": "card", "payload": payload}); err != nil {
			return "", sendError{err}
		}
		for _, id := range a.EvidenceIds {
			if err := t.emit(event{"type": "evidence", "evidence": t.sources[id]}); err != nil {
				return "", sendError{err}
			}
		}
		t.presented = true
		return "推荐卡片已展示（" + strings.Join(names, "、") + "）。接下来用一两句话说明推荐理由，不要重复卡片内容。", nil
	default:
		return "", errors.New("未注册工具 " + name)
	}
	return strings.Join(lines, "\n"), nil
}
