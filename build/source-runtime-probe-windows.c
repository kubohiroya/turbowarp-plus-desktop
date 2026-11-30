#define WIN32_LEAN_AND_MEAN
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <sddl.h>

static BYTE token_data[4096];
static BYTE entropy[32];

// No CRT or console initialization. Probe only the same LPAC policy, not the host registry.
void WINAPI probe_entry(void) {
  HANDLE token = NULL, impersonation = NULL;
  PSECURITY_DESCRIPTOR descriptor = NULL;
  DWORD bytes = 0, app = 0;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY | TOKEN_DUPLICATE, &token) ||
      !GetTokenInformation(token, TokenIsAppContainer, &app, sizeof(app), &bytes) || !app ||
      !GetTokenInformation(token, TokenCapabilities, token_data, sizeof(token_data), &bytes) ||
      ((TOKEN_GROUPS *) token_data)->GroupCount != 0 ||
      !DuplicateToken(token, SecurityImpersonation, &impersonation) ||
      !ConvertStringSecurityDescriptorToSecurityDescriptorW(
        L"O:SYG:SYD:(A;;0x3;;;WD)(A;;0x1;;;AC)(A;;0x2;;;S-1-15-2-2)",
        SDDL_REVISION_1, &descriptor, NULL)) ExitProcess(125);
  GENERIC_MAPPING mapping = {0, 0, 0, 3};
  PRIVILEGE_SET privileges; DWORD length = sizeof(privileges), granted = 0; BOOL status = FALSE;
  if (!AccessCheck(descriptor, impersonation, MAXIMUM_ALLOWED, &mapping, &privileges, &length, &granted, &status) ||
      !status || granted != 2) ExitProcess(125);
  LocalFree(descriptor); CloseHandle(impersonation); CloseHandle(token);
  HMODULE bcrypt = LoadLibraryExW(L"bcrypt.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
  if (!bcrypt) ExitProcess(125);
  union { FARPROC address; LONG (WINAPI *call)(void *, BYTE *, ULONG, ULONG); } function;
  function.address = GetProcAddress(bcrypt, "BCryptGenRandom");
  if (!function.address || function.call(NULL, entropy, (ULONG) sizeof(entropy), 2) != 0) ExitProcess(125);
  FreeLibrary(bcrypt);
  DWORD written = 0;
  if (!WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), "READY\n", 6, &written, NULL) || written != 6) ExitProcess(125);
  ExitProcess(0);
}
