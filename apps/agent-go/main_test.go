package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestScenesAndValidation(t *testing.T) {
	for message, want := range map[string]string{"不想送礼，给自己": "daily", "不是探望，生日": "gift", "送花慰问": "comfort"} {
		if scene(message) != want {
			t.Fatal(message)
		}
	}
	for _, body := range []string{"null", "{}", `{"message":"   "}`, `{"message":"x","threadId":null}`, `{"message":1}`, `{"message":"x","threadId":"🌹🌹🌹🌹"}`} {
		if _, _, ok := parseRequest([]byte(body)); ok {
			t.Fatal(body)
		}
	}
}
func TestCausalScope(t *testing.T) {
	var frames []string
	fresh := func() *turn {
		return &turn{emit: func(e event) error { frames = append(frames, e["type"].(string)); return nil }}
	}
	x := fresh()
	present := string(data.Plans["gift"].Args)
	if _, err := x.tool("present_recommendation", present); err == nil {
		t.Fatal("未检索")
	}
	x.tool("search_catalog", `{"scene":"gift"}`)
	x.tool("search_evidence", "{}")
	if _, err := x.tool("present_recommendation", strings.Replace(present, "fl-101", "fl-001", 1)); err == nil {
		t.Fatal("未命中的商品")
	}
	if _, err := x.tool("present_recommendation", present); err != nil {
		t.Fatal(err)
	}
	for _, y := range []*turn{x, fresh()} {
		if _, err := y.tool("present_recommendation", present); err == nil {
			t.Fatal("重复或跨轮展示")
		}
	}
	if strings.Join(frames, ",") != "card,evidence" {
		t.Fatal(frames)
	}
}
func TestModelAndToolLimits(t *testing.T) {
	for n := range 8 {
		calls := 0
		ask := func(ctx context.Context, history []message, emit func(delta) error) error {
			calls++
			if calls <= n {
				return emit(delta{Calls: []fragment{{ID: "a", Function: function{Name: "search_evidence", Arguments: "{}"}}}})
			}
			return emit(delta{Content: "完成"})
		}
		var frames []string
		_, err := run(context.Background(), []message{{Role: "user", Content: "x"}}, ask, func(e event) error { frames = append(frames, e["type"].(string)); return nil })
		if (err != nil) != (n > 6) || calls > 8 {
			t.Fatal(n, calls, err, frames)
		}
	}
	if maxModels != 8 || maxTools != 6 {
		t.Fatal("不符合 TS 上限")
	}
}
func TestDisconnect(t *testing.T) {
	entered, stopped := make(chan struct{}), make(chan struct{})
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		json.NewDecoder(r.Body).Decode(&body)
		close(entered)
		<-r.Context().Done()
		close(stopped)
	}))
	defer s.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go upstream(s.URL, "test")(ctx, nil, func(delta) error { return nil })
	select {
	case <-entered:
	case <-time.After(time.Second * 3):
		t.Fatal("模型未启动")
	}
	cancel()
	select {
	case <-stopped:
	case <-time.After(time.Second * 3):
		t.Fatal("模型未中止")
	}
}

// 同一次调用发出两个检索，分片组装，首次错引后读工具反馈重试。
func TestParallelSearchAndRepair(t *testing.T) {
	calls := 0
	ask := func(ctx context.Context, h []message, emit func(delta) error) error {
		calls++
		switch calls {
		case 1:
			if err := emit(delta{Calls: []fragment{
				{Index: 0, ID: "e", Function: function{"search_evidence", "{"}},
				{Index: 1, ID: "s", Function: function{"search_catalog", "{"}},
			}}); err != nil {
				return err
			}
			return emit(delta{Calls: []fragment{
				{Index: 0, Function: function{Arguments: "}"}},
				{Index: 1, Function: function{Arguments: `"scene":"gift"}`}},
			}})
		case 2, 3:
			args := string(data.Plans["gift"].Args)
			if calls == 2 {
				args = strings.Replace(args, "fl-101", "missing", 1)
			} else if !h[len(h)-1].Failed || !strings.Contains(h[len(h)-1].Content, "search_catalog") {
				t.Fatal("缺少工具反馈")
			}
			return emit(delta{Calls: []fragment{{ID: "p", Function: function{"present_recommendation", args}}}})
		}
		return emit(delta{Content: "可以考虑礼盒"})
	}
	var types []string
	_, err := run(context.Background(), []message{{Role: "user", Content: "送礼"}}, ask, func(e event) error { types = append(types, e["type"].(string)); return nil })
	if err != nil || calls != 4 || !strings.HasSuffix(strings.Join(types, ","), "card,evidence,token") {
		t.Fatal(err, calls, types)
	}
}

func TestLRUAndSummary(t *testing.T) {
	s := &server{capacity: 2}
	for _, id := range []string{"a", "b", "a", "c"} {
		_, release := s.acquire(id)
		release()
	}
	if s.threads["b"] != nil || len(s.threads) != 2 {
		t.Fatal("LRU")
	}
	h := []message{{Role: "system", Content: "系统"}}
	for i := 0; i < 20; i++ {
		h = append(h, message{Role: "user", Content: strings.Repeat("花", 500)})
	}
	s.summary = func(ctx context.Context, prior []message, emit func(delta) error) error {
		if len(prior) != 9 {
			t.Fatal(len(prior))
		}
		return emit(delta{Content: "预算 100"})
	}
	got, err := s.summarize(context.Background(), h)
	if err != nil || len(got) != 14 || got[1].Content != "预算 100" {
		t.Fatal("摘要", err)
	}
}
