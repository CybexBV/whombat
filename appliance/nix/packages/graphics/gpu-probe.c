// whombat-gpu-probe <render node>: whether the graphics chip behind a render node draws, the way the screen will use
// it (GBM, EGL, OpenGL ES 2). It opens the node, makes an EGL display on GBM, a GLES2 context without a surface,
// draws a triangle over a small texture with a tiny shader (so the driver's shader compiler runs, as for every page)
// and reads a pixel back. On success it prints the driver's own names as one line of JSON
// ({"vendor":…,"renderer":…,"version":…}) and exits 0; on any failure it prints why on stderr and exits 1. The kiosk's
// launcher runs it with a time limit before it lets cage and Chromium use the chip (NX-531).
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <GLES2/gl2.h>
#include <fcntl.h>
#include <gbm.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static int fail(const char *what) {
  fprintf(stderr, "whombat-gpu-probe: %s\n", what);
  return 1;
}

static GLuint shader(GLenum type, const char *src) {
  GLuint s = glCreateShader(type);
  glShaderSource(s, 1, &src, NULL);
  glCompileShader(s);
  GLint ok = 0;
  glGetShaderiv(s, GL_COMPILE_STATUS, &ok);
  return ok ? s : 0;
}

static int fail_egl(const char *what) {
  fprintf(stderr, "whombat-gpu-probe: %s (EGL error 0x%x)\n", what, eglGetError());
  return 1;
}

// A JSON string: the driver's names are printable ASCII, but a quote or a backslash is escaped and anything else
// dropped.
static void json_string(const char *s) {
  putchar('"');
  for (; s && *s; s++) {
    unsigned char c = (unsigned char)*s;
    if (c == '"' || c == '\\') {
      putchar('\\');
      putchar(c);
    } else if (c >= 0x20 && c < 0x7f) {
      putchar(c);
    }
  }
  putchar('"');
}

int main(int argc, char **argv) {
  if (argc != 2) {
    fprintf(stderr, "usage: whombat-gpu-probe /dev/dri/renderD128\n");
    return 2;
  }
  int fd = open(argv[1], O_RDWR | O_CLOEXEC);
  if (fd < 0) return fail("can't open the render node");

  struct gbm_device *gbm = gbm_create_device(fd);
  if (!gbm) return fail("no GBM device (no driver for this chip)");
  // A buffer the way a compositor allocates one.
  struct gbm_bo *bo = gbm_bo_create(gbm, 64, 64, GBM_FORMAT_XRGB8888, GBM_BO_USE_RENDERING);
  if (!bo) return fail("GBM can't allocate a buffer");
  gbm_bo_destroy(bo);

  EGLDisplay dpy = eglGetPlatformDisplay(EGL_PLATFORM_GBM_KHR, gbm, NULL);
  if (dpy == EGL_NO_DISPLAY) return fail_egl("no EGL display on GBM");
  EGLint major, minor;
  if (!eglInitialize(dpy, &major, &minor)) return fail_egl("EGL doesn't initialise");
  const char *exts = eglQueryString(dpy, EGL_EXTENSIONS);
  if (!exts || !strstr(exts, "EGL_KHR_surfaceless_context")) return fail("EGL can't draw without a surface");
  if (!eglBindAPI(EGL_OPENGL_ES_API)) return fail_egl("no OpenGL ES");

  const EGLint config_attrs[] = {EGL_RENDERABLE_TYPE, EGL_OPENGL_ES2_BIT, EGL_NONE};
  EGLConfig config;
  EGLint n = 0;
  if (!eglChooseConfig(dpy, config_attrs, &config, 1, &n) || n < 1) return fail_egl("no OpenGL ES 2 configuration");
  const EGLint ctx_attrs[] = {EGL_CONTEXT_CLIENT_VERSION, 2, EGL_NONE};
  EGLContext ctx = eglCreateContext(dpy, config, EGL_NO_CONTEXT, ctx_attrs);
  if (ctx == EGL_NO_CONTEXT) return fail_egl("no OpenGL ES 2 context");
  if (!eglMakeCurrent(dpy, EGL_NO_SURFACE, EGL_NO_SURFACE, ctx)) return fail_egl("the context can't be made current");

  // Draw: a triangle that covers a 4x4 texture, in a colour the shader gets as a uniform, and read one pixel back.
  GLuint tex, fb;
  glGenTextures(1, &tex);
  glBindTexture(GL_TEXTURE_2D, tex);
  glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, 4, 4, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL);
  glGenFramebuffers(1, &fb);
  glBindFramebuffer(GL_FRAMEBUFFER, fb);
  glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, tex, 0);
  if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE) return fail("can't draw into a texture");
  GLuint vs = shader(GL_VERTEX_SHADER, "attribute vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }");
  GLuint fs = shader(GL_FRAGMENT_SHADER, "precision mediump float; uniform vec4 c; void main() { gl_FragColor = c; }");
  if (!vs || !fs) return fail("the driver can't compile a shader");
  GLuint prog = glCreateProgram();
  glAttachShader(prog, vs);
  glAttachShader(prog, fs);
  glBindAttribLocation(prog, 0, "p");
  glLinkProgram(prog);
  GLint linked = 0;
  glGetProgramiv(prog, GL_LINK_STATUS, &linked);
  if (!linked) return fail("the driver can't link a shader program");
  glUseProgram(prog);
  glUniform4f(glGetUniformLocation(prog, "c"), 0.25f, 0.5f, 0.75f, 1.0f);
  const GLfloat tri[] = {-1.0f, -1.0f, 3.0f, -1.0f, -1.0f, 3.0f};
  glViewport(0, 0, 4, 4);
  glClearColor(0.0f, 0.0f, 0.0f, 1.0f);
  glClear(GL_COLOR_BUFFER_BIT);
  glVertexAttribPointer(0, 2, GL_FLOAT, GL_FALSE, 0, tri);
  glEnableVertexAttribArray(0);
  glDrawArrays(GL_TRIANGLES, 0, 3);
  unsigned char px[4] = {0, 0, 0, 0};
  glReadPixels(1, 1, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, px);
  if (glGetError() != GL_NO_ERROR) return fail("OpenGL ES reported an error");
  const int want[3] = {64, 128, 191};
  for (int i = 0; i < 3; i++) {
    if (abs((int)px[i] - want[i]) > 2) {
      fprintf(stderr, "whombat-gpu-probe: drew %u,%u,%u instead of 64,128,191\n", px[0], px[1], px[2]);
      return 1;
    }
  }

  printf("{\"vendor\":");
  json_string((const char *)glGetString(GL_VENDOR));
  printf(",\"renderer\":");
  json_string((const char *)glGetString(GL_RENDERER));
  printf(",\"version\":");
  json_string((const char *)glGetString(GL_VERSION));
  printf("}\n");

  glDeleteProgram(prog);
  glDeleteShader(vs);
  glDeleteShader(fs);
  glDeleteFramebuffers(1, &fb);
  glDeleteTextures(1, &tex);
  eglMakeCurrent(dpy, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
  eglDestroyContext(dpy, ctx);
  eglTerminate(dpy);
  gbm_device_destroy(gbm);
  close(fd);
  return 0;
}
