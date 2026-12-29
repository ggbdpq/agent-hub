package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

type thread struct {
	mu      sync.Mutex
	history []message
	last    uint64
	users   int
}
type server struct {
	ask      model
	summary  model
	mu       sync.Mutex
	threads  map[string]*thread
	capacity int
	clock    uint64
	instance string
}

func (s *server) acquire(id string) (*thread, func()) {
	s.mu.Lock()
	if s.threads == nil {
		s.threads = map[string]*thread{}
	}
	th := s.threads[id]
	if th == nil {
		th = &thread{}
		s.threads[id] = th
	}
	s.clock++
	th.last = s.clock
	th.users++
	s.prune()
	s.mu.Unlock()
	th.mu.Lock()
	return th, func() {
		th.mu.Unlock()
		s.mu.Lock()
		th.users--
		s.prune()
		s.mu.Unlock()
	}
}
func (s *server) prune() {
	for len(s.threads) > s.capacity {
		var id string
		var oldest *thread
		for key, t := range s.threads {
			if t.users == 0 && (oldest == nil || oldest.last > t.last) {
				id, oldest = key, t
			}
		}
		if oldest == nil {
			return
		}
		delete(s.threads, id)
	}
}

func unique() string {
	var b [16]byte
	rand.Read(b[:])
	return hex.EncodeToString(b[:])
}
func parseRequest(body []byte) (string, string, bool) {
	var fields map[string]json.RawMessage
	if json.Unmarshal(bytes.TrimPrefix(body, []byte{239, 187, 191}), &fields) != nil {
		return "", "", false
	}
	var input, id string
	if json.Unmarshal(fields["message"], &input) != nil {
		return "", "", false
	}
	input = strings.Trim(input, "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff")
	if input == "" || utf8.RuneCountInString(input) > 2000 {
		return "", "", false
	}
	if v, ok := fields["threadId"]; ok {
		if json.Unmarshal(v, &id) != nil || utf8.RuneCountInString(id) < 8 || utf8.RuneCountInString(id) > 64 {
			return "", "", false
		}
	} else {
		id = unique()
	}
	return input, id, true
}

var evidencePath = regexp.MustCompile(`^/api/evidence/([\w-]+)$`)

func (s *server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if s.instance != "" {
		w.Header().Set("X-Hub-Service", "go-scripted-v1")
		w.Header().Set("X-Hub-Instance", s.instance)
	}
	path := r.URL.EscapedPath()
	if r.Method == "GET" && path == "/healthz" {
		io.WriteString(w, "ok")
		return
	}
	if m := evidencePath.FindStringSubmatch(path); r.Method == "GET" && m != nil {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		for _, e := range data.Evidence {
			if e["id"] == m[1] {
				json.NewEncoder(w).Encode(e)
				return
			}
		}
		w.WriteHeader(404)
		json.NewEncoder(w).Encode(event{"detail": "evidence not found"})
		return
	}
	if r.Method != "POST" || path != "/api/agent/chat" {
		w.WriteHeader(404)
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
	text, id, ok := parseRequest(body)
	if err != nil || !ok {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(422)
		json.NewEncoder(w).Encode(event{"detail": []event{{"message": "无效的花语请求"}}})
		return
	}
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no")
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	emit := func(e event) error {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		raw, err := json.Marshal(e)
		if err == nil {
			_, err = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", e["type"], raw)
		}
		if err == nil {
			err = http.NewResponseController(w).Flush()
		}
		if err != nil {
			cancel()
		}
		return err
	}
	th, release := s.acquire(id)
	defer release()
	if ctx.Err() != nil {
		return
	}
	history := th.history
	if len(history) == 0 {
		history = []message{{Role: "system", Content: data.System}}
	}
	if s.summary != nil {
		history, err = s.summarize(ctx, history)
	}
	if err == nil {
		history, err = run(ctx, append(history, message{Role: "user", Content: text}), s.ask, emit)
	}
	if ctx.Err() != nil {
		return
	}
	if err != nil {
		msg := "智能体运行出错"
		var status statusError
		if errors.As(err, &status) || errors.Is(err, limit) {
			msg = err.Error()
		}
		emit(event{"type": "error", "code": "server", "message": msg})
		return
	}
	if emit(event{"type": "done", "replyId": unique()[:12]}) == nil {
		th.history = history
	}
}

func (s *server) summarize(ctx context.Context, h []message) ([]message, error) {
	// ponytail: 用 UTF-8 字节估算长对话阈值，精确计费需供应商分词器。
	if len(h) <= 13 {
		return h, nil
	}
	raw, _ := json.Marshal(h)
	if len(raw) < 6000*4 {
		return h, nil
	}
	cut := len(h) - 12
	for cut > 1 && h[cut].Role != "user" {
		cut--
	}
	if cut <= 1 {
		return h, nil
	}
	var result strings.Builder
	input := append([]message{{Role: "system", Content: "请概括顾客预算、偏好和已有推荐，不新增事实。"}}, h[1:cut]...)
	err := s.summary(ctx, input, func(d delta) error { result.WriteString(d.Content); return nil })
	if err != nil {
		return nil, err
	}
	if result.Len() == 0 {
		return nil, errors.New("摘要为空")
	}
	return append([]message{h[0], {Role: "system", Content: result.String()}}, h[cut:]...), nil
}
func main() {
	port := flag.Int("port", 8810, "回环端口")
	base := flag.String("model-url", "", "仅本地 OpenAI 兼容服务")
	name := flag.String("model", "", "本地模型名")
	summary := flag.String("summary", os.Getenv("AGENT_SUMMARY_MODEL"), "本地摘要模型")
	flag.Parse()
	n := 1000
	if v, ok := os.LookupEnv("AGENT_MAX_THREADS"); ok {
		var err error
		n, err = strconv.Atoi(v)
		if err != nil || n < 1 {
			log.Fatal("AGENT_MAX_THREADS 必须是正整数")
		}
	}
	s := &server{ask: scripted, capacity: n, instance: unique()}
	if *base != "" {
		u, err := url.Parse(*base)
		if err != nil || u.Scheme != "http" || u.Hostname() != "127.0.0.1" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || *name == "" {
			log.Fatal("仅支持显式指定的回环测试服务和模型名")
		}
		s.instance = ""
		s.ask = upstream(*base, *name)
		if *summary != "" {
			s.summary = upstream(*base, *summary)
		}
	} else if *name != "" || *summary != "" || os.Getenv("OPENAI_API_KEY") != "" || os.Getenv("OPENAI_MODEL") != "" || os.Getenv("OPENAI_BASE_URL") != "" || os.Getenv("OPENAI_PROVIDER") != "" {
		log.Fatal("离线引擎不使用外部模型配置，请使用 -model-url 和 -model 连接本地测试服务")
	}
	srv := http.Server{Addr: fmt.Sprintf("127.0.0.1:%d", *port), Handler: s, ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 60 * time.Second}
	log.Fatal(srv.ListenAndServe())
}
