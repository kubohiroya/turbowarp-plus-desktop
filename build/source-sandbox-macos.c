#include <errno.h>
#include <libproc.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/select.h>
#include <time.h>
#include <unistd.h>

// The worker remains under sandbox-exec. This independent supervisor survives a failed JavaScript main process.
static int same_process(pid_t pid, const struct proc_bsdinfo *initial) {
  struct proc_bsdinfo current;
  return proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &current, sizeof(current)) == sizeof(current) &&
    current.pbi_start_tvsec == initial->pbi_start_tvsec && current.pbi_start_tvusec == initial->pbi_start_tvusec;
}
static uint64_t milliseconds(void) {
  struct timespec now;
  if (clock_gettime(CLOCK_MONOTONIC, &now)) return 0;
  return (uint64_t)now.tv_sec * 1000 + (uint64_t)now.tv_nsec / 1000000;
}
int main(int argc, char **argv) {
  if (argc == 2 && !strcmp(argv[1], "--probe")) {
    struct proc_taskinfo task;
    return proc_pidinfo(getpid(), PROC_PIDTASKINFO, 0, &task, sizeof(task)) == sizeof(task) ? 0 : 125;
  }
  if (argc != 5) return 125;
  pid_t worker = (pid_t)strtol(argv[1], NULL, 10), parent = (pid_t)strtol(argv[2], NULL, 10);
  unsigned long deadline = strtoul(argv[3], NULL, 10), resident = strtoul(argv[4], NULL, 10);
  if (worker < 1 || parent != getppid() || deadline < 1 || deadline > 120000 || resident < 1024 * 1024 || resident > 512UL * 1024 * 1024) return 125;
  struct proc_bsdinfo initial;
  if (proc_pidinfo(worker, PROC_PIDTBSDINFO, 0, &initial, sizeof(initial)) != sizeof(initial) || initial.pbi_ppid != (unsigned)parent) return 125;
  if (fputs("READY\n", stdout) < 0 || fflush(stdout)) return 125;
  uint64_t started = milliseconds();
  unsigned failed = 0;
  int result = 0;
  while (same_process(worker, &initial)) {
    fd_set read; FD_ZERO(&read); FD_SET(STDIN_FILENO, &read);
    struct timeval poll = {.tv_sec = 0, .tv_usec = 20000};
    int readable = select(1, &read, NULL, NULL, &poll);
    if (readable < 0 && errno == EINTR) continue;
    if (readable != 0) break;
    if (!milliseconds() || milliseconds() - started >= deadline) { result = 124; break; }
    struct proc_taskinfo task;
    if (proc_pidinfo(worker, PROC_PIDTASKINFO, 0, &task, sizeof(task)) != sizeof(task)) {
      if (++failed >= 3) { result = 125; break; }
    } else {
      failed = 0;
      if (task.pti_resident_size > resident) { result = 123; break; }
    }
  }
  if (same_process(worker, &initial)) kill(worker, SIGKILL);
  return result;
}
