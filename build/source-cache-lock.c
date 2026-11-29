#include <stdio.h>
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <fcntl.h>
#include <io.h>
int wmain(int argc, wchar_t **argv) {
  if (argc != 2) return 125;
  if (_setmode(_fileno(stdout), _O_BINARY) == -1) return 125;
  HANDLE file = CreateFileW(argv[1], GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE,
    NULL, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT, NULL);
  if (file == INVALID_HANDLE_VALUE) return 125;
  BY_HANDLE_FILE_INFORMATION info;
  if (!GetFileInformationByHandle(file, &info) || (info.dwFileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY)) ||
      info.nNumberOfLinks != 1) { CloseHandle(file); return 125; }
  OVERLAPPED range = {0};
  if (!LockFileEx(file, LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY, 0, MAXDWORD, MAXDWORD, &range)) {
    CloseHandle(file); return 123;
  }
#else
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
int main(int argc, char **argv) {
  if (argc != 2) return 125;
  int file = open(argv[1], O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC, 0600);
  if (file < 0) return 125;
  struct stat info;
  if (fstat(file, &info) || !S_ISREG(info.st_mode) || info.st_nlink != 1) { close(file); return 125; }
  struct flock range = {0}; range.l_type = F_WRLCK; range.l_whence = SEEK_SET;
  if (fcntl(file, F_SETLK, &range)) { close(file); return 123; }
#endif
  // No pathname-based stale lock recovery is needed. Kernel ownership ends on helper or parent death.
  if (fputs("READY\n", stdout) < 0 || fflush(stdout)) return 125;
  (void)getchar();
#ifdef _WIN32
  CloseHandle(file);
#else
  close(file);
#endif
  return 0;
}
