#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/landlock.h>
#include <linux/seccomp.h>
#include <sched.h>
#include <signal.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/ioctl.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

// This helper is part of the application, never supplied by an extension or found through PATH.
static void stop_at(int line) { dprintf(STDERR_FILENO, "SANDBOX_LINUX:%d:errno=%d\n", line, errno); _exit(125); }
#define stop() stop_at(__LINE__)
static void allow_path(int rules, const char *name, uint64_t rights, int required) {
  int fd = open(name, O_PATH | O_CLOEXEC | O_NOFOLLOW);
  if (fd < 0) { if (required) stop(); return; }
  struct stat info;
  if (fstat(fd, &info) || (!S_ISREG(info.st_mode) && !S_ISDIR(info.st_mode) && !S_ISCHR(info.st_mode))) stop();
  if (!S_ISDIR(info.st_mode)) rights &= ~LANDLOCK_ACCESS_FS_READ_DIR;
  struct landlock_path_beneath_attr rule = {.allowed_access = rights, .parent_fd = fd};
  if (syscall(SYS_landlock_add_rule, rules, LANDLOCK_RULE_PATH_BENEATH, &rule, 0)) stop();
  close(fd);
}

#define DENY(n) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_##n, 0, 1), BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM)
static void filter(void) {
  struct sock_filter code[] = {
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, arch)),
#if defined(__x86_64__)
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, AUDIT_ARCH_X86_64, 1, 0),
#elif defined(__aarch64__)
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, AUDIT_ARCH_AARCH64, 1, 0),
#else
#error Unsupported compiler sandbox architecture
#endif
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS),
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr)),
    // Reject x32 syscall aliases on x86_64 as well as foreign syscall tables.
    BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K, 0x40000000, 0, 1),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS),
    // New syscall families require a reviewed policy update rather than inheriting an implicit allowance.
    BPF_JUMP(BPF_JMP | BPF_JGE | BPF_K, 451, 0, 1),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM),
    DENY(socket), DENY(socketpair), DENY(connect), DENY(bind), DENY(listen), DENY(accept), DENY(accept4),
    DENY(sendto), DENY(sendmsg), DENY(sendmmsg), DENY(recvfrom), DENY(recvmsg), DENY(recvmmsg),
    DENY(ptrace), DENY(process_vm_readv), DENY(process_vm_writev), DENY(pidfd_open), DENY(pidfd_getfd), DENY(pidfd_send_signal),
    DENY(kill), DENY(tkill), DENY(execve), DENY(unshare), DENY(setns), DENY(mount), DENY(umount2), DENY(pivot_root), DENY(chroot),
    DENY(rt_sigqueueinfo), DENY(rt_tgsigqueueinfo),
    // libuv makes inherited stdio nonblocking. No other descriptor or device control is granted.
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_ioctl, 0, 6),
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[0])),
    BPF_JUMP(BPF_JMP | BPF_JGT | BPF_K, 2, 3, 0),
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[1])),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, FIONBIO, 0, 1),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_prctl, 0, 4),
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[0])),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, PR_SET_PDEATHSIG, 0, 1),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
    DENY(setpriority), DENY(sched_setscheduler), DENY(sched_setparam), DENY(sched_setaffinity), DENY(sched_setattr),
    DENY(bpf), DENY(perf_event_open), DENY(userfaultfd), DENY(io_uring_setup), DENY(open_by_handle_at), DENY(name_to_handle_at),
    DENY(add_key), DENY(request_key), DENY(keyctl), DENY(memfd_create),
    DENY(chmod), DENY(fchmod), DENY(fchmodat), DENY(chown), DENY(fchown), DENY(fchownat),
    DENY(setxattr), DENY(lsetxattr), DENY(fsetxattr), DENY(removexattr), DENY(lremovexattr), DENY(fremovexattr),
    DENY(getxattr), DENY(lgetxattr), DENY(fgetxattr), DENY(listxattr), DENY(llistxattr), DENY(flistxattr),
    DENY(utimensat),
#ifdef SYS_fchmodat2
    DENY(fchmodat2),
#endif
#if defined(__x86_64__)
    DENY(lchown), DENY(utime), DENY(utimes), DENY(futimesat),
#endif
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_tgkill, 0, 4),
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[0])),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (unsigned)getpid(), 1, 0),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_fcntl, 0, 6),
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[1])),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, F_SETOWN, 3, 0),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, F_SETOWN_EX, 2, 0),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, F_SETSIG, 1, 0),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_prlimit64, 0, 4),
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[0])),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0, 1, 0),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
    // clone3 must report ENOSYS so libc can use the inspectable legacy thread creation call.
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_clone3, 0, 1),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | ENOSYS),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_clone, 0, 4),
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[0])),
    BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K, CLONE_THREAD, 1, 0),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
#if defined(__x86_64__)
    DENY(fork), DENY(vfork),
#endif
    // The only initial exec uses a close-on-exec descriptor. Landlock independently limits EXECUTE to that file.
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_execveat, 0, 4),
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[0])),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 3, 1, 0),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW)
  };
  struct sock_fprog program = {.len = (unsigned short)(sizeof(code) / sizeof(code[0])), .filter = code};
  if (prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &program)) stop();
}

int main(int argc, char **argv) {
  int abi = syscall(SYS_landlock_create_ruleset, NULL, 0, LANDLOCK_CREATE_RULESET_VERSION);
  if (abi < 3 || prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0)) stop();
  if (argc == 2 && !strcmp(argv[1], "--probe")) {
    struct landlock_ruleset_attr probe = {.handled_access_fs = LANDLOCK_ACCESS_FS_READ_FILE | LANDLOCK_ACCESS_FS_WRITE_FILE};
    int rules = syscall(SYS_landlock_create_ruleset, &probe, sizeof(probe), 0);
    if (rules < 0 || syscall(SYS_landlock_restrict_self, rules, 0)) stop();
    close(rules); filter();
    // A null argument cannot change stdio flags; it distinguishes permission from a kernel argument error.
    errno = 0; (void)ioctl(0, FIONBIO, NULL); if (errno == EPERM) stop();
    errno = 0; (void)ioctl(3, FIONBIO, NULL); if (errno != EPERM) stop();
    errno = 0; (void)ioctl(0, TIOCSTI, NULL); if (errno != EPERM) stop();
    errno = 0; (void)prctl(PR_SET_PDEATHSIG, 0); if (errno != EPERM) stop();
    return 0;
  }
  if (argc != 4 || argv[1][0] != '/' || argv[2][0] != '/' || argv[3][0] != '/') stop();
  pid_t parent = getppid();
  if (parent <= 1 || prctl(PR_SET_PDEATHSIG, SIGKILL) || getppid() != parent) stop();
  // Only private inherited pipes and the initial executable descriptor survive.
  if (syscall(SYS_close_range, 3U, ~0U, 0)) stop();
  int runtime = open(argv[1], O_PATH | O_CLOEXEC | O_NOFOLLOW);
  if (runtime != 3) stop();
  uint64_t access = LANDLOCK_ACCESS_FS_EXECUTE | LANDLOCK_ACCESS_FS_WRITE_FILE |
    LANDLOCK_ACCESS_FS_READ_FILE | LANDLOCK_ACCESS_FS_READ_DIR | LANDLOCK_ACCESS_FS_REMOVE_DIR |
    LANDLOCK_ACCESS_FS_REMOVE_FILE | LANDLOCK_ACCESS_FS_MAKE_CHAR | LANDLOCK_ACCESS_FS_MAKE_DIR |
    LANDLOCK_ACCESS_FS_MAKE_REG | LANDLOCK_ACCESS_FS_MAKE_SOCK | LANDLOCK_ACCESS_FS_MAKE_FIFO |
    LANDLOCK_ACCESS_FS_MAKE_BLOCK | LANDLOCK_ACCESS_FS_MAKE_SYM | LANDLOCK_ACCESS_FS_REFER | LANDLOCK_ACCESS_FS_TRUNCATE;
  struct landlock_ruleset_attr attributes = {.handled_access_fs = access};
  int rules = syscall(SYS_landlock_create_ruleset, &attributes, sizeof(attributes), 0);
  if (rules < 0) stop();
  const uint64_t read = LANDLOCK_ACCESS_FS_READ_FILE | LANDLOCK_ACCESS_FS_READ_DIR;
  allow_path(rules, argv[1], LANDLOCK_ACCESS_FS_EXECUTE | LANDLOCK_ACCESS_FS_READ_FILE, 1);
  allow_path(rules, argv[2], read, 1);
  // System libraries are immutable host dependencies, not the portable runtime's whole directory.
  const char *system[] = {"/usr/lib", "/lib", "/lib64", "/etc/ld.so.cache", "/dev/urandom", "/dev/random", "/dev/null"};
  for (unsigned i = 0; i < sizeof(system) / sizeof(system[0]); i++) {
    char *resolved = realpath(system[i], NULL);
    if (resolved) { allow_path(rules, resolved, read, 0); free(resolved); }
  }
#if defined(__x86_64__)
  char *loader = realpath("/lib64/ld-linux-x86-64.so.2", NULL);
#else
  char *loader = realpath("/lib/ld-linux-aarch64.so.1", NULL);
#endif
  if (!loader) stop();
  allow_path(rules, loader, LANDLOCK_ACCESS_FS_EXECUTE | LANDLOCK_ACCESS_FS_READ_FILE, 1);
  free(loader);
  char *folder = strdup(argv[1]);
  char *slash = strrchr(folder, '/');
  if (!slash) stop();
  *slash = 0;
  const char *support[] = {"libffmpeg.so", "icudtl.dat", "snapshot_blob.bin", "v8_context_snapshot.bin"};
  for (unsigned i = 0; i < sizeof(support) / sizeof(support[0]); i++) {
    char *file;
    if (asprintf(&file, "%s/%s", folder, support[i]) < 0) stop();
    allow_path(rules, file, LANDLOCK_ACCESS_FS_READ_FILE, 0); free(file);
  }
  free(folder);
  if (syscall(SYS_landlock_restrict_self, rules, 0)) stop();
  close(rules);
  struct rlimit cpu = {15, 15}, size = {0, 0}, open_files = {256, 256}, core = {0, 0};
  if (setrlimit(RLIMIT_CPU, &cpu) || setrlimit(RLIMIT_FSIZE, &size) ||
      setrlimit(RLIMIT_NOFILE, &open_files) || setrlimit(RLIMIT_CORE, &core) || chdir(argv[2])) stop();
  filter();
  char *args[] = {argv[1], "--max-old-space-size=128", argv[3], NULL};
  char *env[] = {"ELECTRON_RUN_AS_NODE=1", "RAYON_NUM_THREADS=2", "UV_THREADPOOL_SIZE=2", NULL};
  syscall(SYS_execveat, runtime, "", args, env, AT_EMPTY_PATH);
  stop();
}
