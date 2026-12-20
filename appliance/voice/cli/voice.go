package cli

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/CybexBV/whombat/appliance/helper/pkg/peercred"
	"github.com/CybexBV/whombat/appliance/voice/internal/api"
	"github.com/CybexBV/whombat/appliance/voice/internal/engine"
	"github.com/CybexBV/whombat/appliance/voice/internal/jobs"
	"github.com/CybexBV/whombat/appliance/voice/internal/models"
	"github.com/CybexBV/whombat/appliance/voice/internal/sound"
	"github.com/CybexBV/whombat/contracts/go/local"
)

// RunVoice executes whombat-voice with the given CLI arguments (without argv[0]).
func RunVoice(args []string) int {
	fs := flag.NewFlagSet("whombat-voice", flag.ContinueOnError)
	socket := fs.String("socket", local.VoiceSocketDefault, "the socket (ignored under socket activation)")
	whisper := fs.String("whisper", "whisper-cli", "whisper.cpp's whisper-cli")
	parakeet := fs.String("parakeet", "parakeet-cli", "whisper.cpp's parakeet-cli")
	probe := fs.String("gpu-probe", "", "voice-gpu-probe (empty: speech runs on the processor)")
	modelsDir := fs.String("models", "", "the downloaded speech models (read only)")
	manifest := fs.String("manifest", "", "the release's speech models (models.Manifest)")
	env := fs.String("env", "", "comma-separated KEY=VALUE for the speech programs (the Vulkan drivers, the shader cache)")
	kokoro := fs.String("kokoro", "kokoro-speak", "kokoro-speak (Kokoro through sherpa-onnx)")
	kokoroModel := fs.String("kokoro-model", "", "the Kokoro model's directory (model.onnx, voices.bin, tokens.txt, lexicon-us-en.txt)")
	kokoroVoices := fs.String("kokoro-voices", "heart=3:us", "the voices, name=speaker:accent (us or gb)[:man|woman], the default first")
	supertonic := fs.String("supertonic", "", "supertonic-speak (Supertonic 3 through sherpa-onnx; empty: no Dutch)")
	supertonicModel := fs.String("supertonic-model", "", "the Supertonic model's directory (the int8 ONNX files, tts.json, unicode_indexer.bin, voice.bin)")
	supertonicSpeakers := fs.String("supertonic-speakers", "1,8", "Supertonic's speakers for a woman's and a man's voice (0-4 women, 5-9 men)")
	allow := fs.String("allow-uid", "", "comma-separated uids that may connect (SO_PEERCRED); empty: the socket's mode decides")
	threads := fs.Int("threads", 0, "whisper's and Kokoro's threads (0: the CPUs this process may use, at most 8)")
	queue := fs.Int("queue", local.VoiceQueueMax, "jobs that may wait behind the running one")
	pcm := fs.String("pcm", sound.PCMFile, "the kernel's ALSA PCM list")
	tmp := fs.String("tmp", os.TempDir(), "where each job's files live while it runs (a private tmpfs)")
	sttTimeout := fs.Duration("stt-timeout", 90*time.Second, "longest speech-to-text job")
	ttsTimeout := fs.Duration("tts-timeout", 60*time.Second, "longest text-to-speech job")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}

	uids, err := parseUIDs(*allow)
	voices, verr := engine.ParseKokoroVoices(*kokoroVoices)
	if err == nil {
		err = verr
	}
	woman, man, serr := parseSpeakers(*supertonicSpeakers)
	if err == nil {
		err = serr
	}
	m, merr := models.Load(*manifest)
	if err == nil {
		err = merr
	}
	if err != nil || *modelsDir == "" || *kokoroModel == "" || *queue < 0 {
		fmt.Fprintln(os.Stderr, "whombat-voice: --models, --manifest and --kokoro-model are required; --allow-uid is a list of uids:", err)
		return 2
	}
	logf := func(f string, a ...any) { fmt.Fprintf(os.Stderr, f+"\n", a...) }
	dir, err := filepath.Abs(*modelsDir)
	if err != nil {
		fmt.Fprintln(os.Stderr, "whombat-voice:", err)
		return 2
	}
	stt := &engine.STT{
		Whisper: *whisper, Parakeet: *parakeet, Probe: *probe, Dir: dir, Manifest: m,
		Threads: *threads, TmpDir: *tmp, Timeout: *sttTimeout, Env: splitList(*env), Log: logf,
	}
	tts := engine.TTS{
		Kokoro: engine.Kokoro{Bin: *kokoro, Model: *kokoroModel, Voices: voices, Threads: *threads, TmpDir: *tmp, Timeout: *ttsTimeout},
		Dutch: engine.Supertonic{
			Bin: *supertonic, Model: *supertonicModel, Dir: dir, Manifest: m, Woman: woman, Man: man, Threads: *threads, TmpDir: *tmp, Timeout: *ttsTimeout,
		},
	}
	s := &api.Server{
		Engine:    both{stt, tts},
		Jobs:      jobs.New(*queue),
		Sound:     func() sound.Devices { return sound.Read(*pcm) },
		AllowUIDs: uids,
		Log:       logf,
	}

	l, err := listener(*socket, "voice.sock")
	if err != nil {
		fmt.Fprintln(os.Stderr, "whombat-voice:", err)
		return 1
	}
	srv := &http.Server{
		Handler:           s.Handler(),
		ConnContext:       peercred.ConnContext,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      3*max(*sttTimeout, *ttsTimeout) + 10*time.Second,
		IdleTimeout:       time.Minute,
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	go func() {
		<-ctx.Done()
		notify("STOPPING=1")
		c, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(c)
	}()
	ms := stt.Models()
	status := fmt.Sprintf("speech models %s, text to speech %s in %s, threads %d", modelWord(ms), word(tts.Ready()),
		strings.Join(tts.Languages(), " and "), engine.Threads(*threads))
	fmt.Fprintln(os.Stderr, "whombat-voice:", status)
	notify("READY=1\nSTATUS=" + status)
	if err := srv.Serve(l); err != nil && !errors.Is(err, http.ErrServerClosed) {
		fmt.Fprintln(os.Stderr, "whombat-voice:", err)
		return 1
	}
	return 0
}

type both struct {
	*engine.STT
	engine.TTS
}

func (b both) TTSReady() bool { return b.TTS.Ready() }

func parseSpeakers(s string) (int, int, error) {
	a, b, ok := strings.Cut(s, ",")
	woman, err1 := strconv.Atoi(strings.TrimSpace(a))
	man, err2 := strconv.Atoi(strings.TrimSpace(b))
	if !ok || err1 != nil || err2 != nil || woman < 0 || woman > 9 || man < 0 || man > 9 {
		return 0, 0, fmt.Errorf("--supertonic-speakers: not woman,man: %q", s)
	}
	return woman, man, nil
}

func modelWord(ms []string) string {
	if len(ms) == 0 {
		return "not downloaded yet"
	}
	return strings.Join(ms, " and ")
}

func splitList(s string) []string {
	var out []string
	for _, f := range strings.Split(s, ",") {
		if f = strings.TrimSpace(f); f != "" {
			out = append(out, f)
		}
	}
	return out
}

func word(ok bool) string {
	if ok {
		return "ready"
	}
	return "missing"
}
