#define WIN32_LEAN_AND_MEAN
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#endif
#include <windows.h>
#include <sddl.h>

// Test-only Win32 entry point: no CRT startup, console device, locale or filesystem initialization.
static const wchar_t *prefix = L"Software\\TurboWarpPlusSandboxProbe\\";
static BYTE token_data[4096];
static BYTE entropy_data[64];
static char input[2048], output[1024];
static wchar_t identifier[64], user[256], key[768], environment[512], mode[64];
static size_t output_length;
static DECLSPEC_NORETURN void fail(DWORD code) { ExitProcess(code); }
static size_t wide_length(const wchar_t *value) {
  const volatile wchar_t *source = value;
  size_t n = 0; while (source[n]) ++n; return n;
}
static void append_wide(wchar_t *buffer, size_t capacity, const wchar_t *value) {
  size_t n = wide_length(buffer);
  volatile wchar_t *target = buffer;
  while (*value) { if (n + 1 >= capacity) fail(30); target[n++] = *value++; }
  target[n] = 0;
}
static int equal(const wchar_t *a, const wchar_t *b) {
  while (*a && *a == *b) { ++a; ++b; } return *a == *b;
}
static const wchar_t *argument(const wchar_t *source, wchar_t *buffer, size_t capacity) {
  while (*source == L' ' || *source == L'\t') ++source;
  int quoted = *source == L'"'; if (quoted) ++source;
  size_t n = 0;
  while (*source && (quoted ? *source != L'"' : *source != L' ' && *source != L'\t')) {
    if (n + 1 >= capacity) fail(31); buffer[n++] = *source++;
  }
  buffer[n] = 0; if (quoted && *source == L'"') ++source; return source;
}
static int guid(const wchar_t *value) {
  if (wide_length(value) != 36) return 0;
  for (int i = 0; i < 36; ++i) if (!((value[i] >= L'0' && value[i] <= L'9') ||
      (value[i] >= L'a' && value[i] <= L'f') || value[i] == L'-')) return 0;
  return 1;
}
static void write_bytes(const char *bytes, DWORD length) {
  DWORD written = 0;
  if (!WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), bytes, length, &written, NULL) || written != length) fail(32);
}
static void append(const char *value) {
  volatile char *target = output;
  while (*value) { if (output_length + 1 >= sizeof(output)) fail(33); target[output_length++] = *value++; }
}
static void number(DWORD value) {
  char digits[16]; size_t n = 0;
  do { digits[n++] = (char) ('0' + value % 10); value /= 10; } while (value);
  while (n) { char text[2] = {digits[--n], 0}; append(text); }
}
static DWORD registry_access(const wchar_t *name, REGSAM rights) {
  HKEY handle = NULL;
  LSTATUS result = RegOpenKeyExW(HKEY_USERS, name, 0, rights, &handle);
  if (handle) RegCloseKey(handle);
  return (DWORD) result;
}
static int lpac(HANDLE token) {
  HANDLE impersonation = NULL; PSECURITY_DESCRIPTOR descriptor = NULL;
  if (!DuplicateToken(token, SecurityImpersonation, &impersonation)) return 0;
  // The ordinary-token check needs a World ACE; the lowbox check must still distinguish AC (3) from LPAC (2).
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(L"O:SYG:SYD:(A;;0x3;;;WD)(A;;0x1;;;AC)(A;;0x2;;;S-1-15-2-2)",
      SDDL_REVISION_1, &descriptor, NULL)) { CloseHandle(impersonation); return 0; }
  GENERIC_MAPPING mapping = {0, 0, 0, 3};
  PRIVILEGE_SET privileges; DWORD size = sizeof(privileges), granted = 0; BOOL status = FALSE;
  BOOL checked = AccessCheck(descriptor, impersonation, MAXIMUM_ALLOWED, &mapping, &privileges, &size, &granted, &status);
  LocalFree(descriptor); CloseHandle(impersonation);
  return checked && status && granted == 2;
}
static DECLSPEC_NORETURN void rng_diagnostic(void) {
  HANDLE token = NULL; DWORD size = 0, app_container = 0;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY | TOKEN_DUPLICATE, &token) ||
      !GetTokenInformation(token, TokenIsAppContainer, &app_container, sizeof(app_container), &size) ||
      !GetTokenInformation(token, TokenCapabilities, token_data, sizeof(token_data), &size)) fail(40);
  append("{\"appContainer\":"); number(app_container); append(",\"lpac\":"); number((DWORD) lpac(token));
  append(",\"capabilityCount\":"); number(((TOKEN_GROUPS *) token_data)->GroupCount);
  CloseHandle(token);
  HMODULE bcrypt = LoadLibraryExW(L"bcrypt.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
  DWORD bcrypt_status = bcrypt ? ERROR_PROC_NOT_FOUND : GetLastError();
  if (bcrypt) {
    union { FARPROC address; LONG (WINAPI *call)(void *, BYTE *, ULONG, ULONG); } function;
    function.address = GetProcAddress(bcrypt, "BCryptGenRandom");
    if (function.address) bcrypt_status = (DWORD) function.call(NULL, entropy_data, sizeof(entropy_data), 2);
    FreeLibrary(bcrypt);
  }
  HMODULE primitives = LoadLibraryExW(L"bcryptprimitives.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
  DWORD process_prng_status = primitives ? ERROR_PROC_NOT_FOUND : GetLastError();
  if (primitives) {
    union { FARPROC address; BOOL (WINAPI *call)(BYTE *, SIZE_T); } function;
    function.address = GetProcAddress(primitives, "ProcessPrng");
    if (function.address) process_prng_status = function.call(entropy_data, sizeof(entropy_data)) ? 0 : ERROR_GEN_FAILURE;
    FreeLibrary(primitives);
  }
  append(",\"bcryptStatus\":"); number(bcrypt_status);
  append(",\"processPrngStatus\":"); number(process_prng_status); append("}\n");
  write_bytes(output, (DWORD) output_length); fail(0);
}
void WINAPI probe_entry(void) {
  // Skip the executable token without materializing or canonicalizing its host ancestors.
  const wchar_t *command = GetCommandLineW();
  while (*command == L' ' || *command == L'\t') ++command;
  if (*command == L'"') { ++command; while (*command && *command != L'"') ++command; if (*command) ++command; }
  else while (*command && *command != L' ' && *command != L'\t') ++command;
  command = argument(command, mode, 64);
  if (equal(mode, L"--create") || equal(mode, L"--delete")) {
    argument(command, identifier, 64); if (!guid(identifier)) fail(10);
    append_wide(key, 768, prefix); append_wide(key, 768, identifier);
    if (equal(mode, L"--delete")) fail((DWORD) RegDeleteTreeW(HKEY_CURRENT_USER, key));
    HKEY handle = NULL; DWORD disposition = 0;
    if (RegCreateKeyExW(HKEY_CURRENT_USER, key, 0, NULL, 0, KEY_SET_VALUE, NULL, &handle, &disposition) != ERROR_SUCCESS) fail(11);
    if (disposition != REG_CREATED_NEW_KEY) { RegCloseKey(handle); fail(12); }
    const wchar_t value[] = L"fake-test-credential";
    LSTATUS result = RegSetValueExW(handle, L"credential", 0, REG_SZ, (const BYTE *) value, (DWORD) sizeof(value));
    RegCloseKey(handle); if (result != ERROR_SUCCESS) { RegDeleteTreeW(HKEY_CURRENT_USER, key); fail(13); }
    HANDLE token = NULL; DWORD size = 0; LPWSTR sid = NULL;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) { RegDeleteTreeW(HKEY_CURRENT_USER, key); fail(14); }
    BOOL ok = GetTokenInformation(token, TokenUser, token_data, sizeof(token_data), &size);
    CloseHandle(token);
    if (!ok || !ConvertSidToStringSidW(((TOKEN_USER *) token_data)->User.Sid, &sid)) { RegDeleteTreeW(HKEY_CURRENT_USER, key); fail(15); }
    // A textual SID contains only ASCII; no credential values are returned.
    const wchar_t *cursor = sid;
    while (*cursor) { if (*cursor > 127) fail(16); char text[2] = {(char) *cursor++, 0}; append(text); }
    LocalFree(sid);
    append("\n"); write_bytes(output, (DWORD) output_length); fail(0);
  }
  size_t length = 0;
  for (;;) {
    DWORD count = 0;
    if (!ReadFile(GetStdHandle(STD_INPUT_HANDLE), input + length, (DWORD) (sizeof(input) - 1 - length), &count, NULL)) {
      if (GetLastError() == ERROR_BROKEN_PIPE) break; fail(20);
    }
    if (!count) break;
    length += count; if (length >= sizeof(input) - 1) fail(20);
  }
  input[length] = 0;
  // Fixed diagnostic request only; never return generated bytes or credential values.
  if (length == 4 && input[0] == 'r' && input[1] == 'n' && input[2] == 'g' && input[3] == '\n') rng_diagnostic();
  size_t split = 0; while (split < length && input[split] != '\n') ++split;
  if (split == length) fail(20); input[split++] = 0;
  if (!MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, input, -1, identifier, 64) || !guid(identifier)) fail(21);
  size_t end = split; while (end < length && input[end] != '\r' && input[end] != '\n') ++end; input[end] = 0;
  if (!MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, input + split, -1, user, 256)) fail(22);
  PSID valid_user = NULL; if (!ConvertStringSidToSidW(user, &valid_user)) fail(23); LocalFree(valid_user);
  append_wide(key, 768, user); append_wide(key, 768, L"\\"); append_wide(key, 768, prefix); append_wide(key, 768, identifier);
  append_wide(environment, 512, user); append_wide(environment, 512, L"\\Environment");
  HANDLE token = NULL; DWORD size = 0, app_container = 0;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY | TOKEN_DUPLICATE, &token)) fail(24);
  if (!GetTokenInformation(token, TokenIsAppContainer, &app_container, sizeof(app_container), &size) ||
      !GetTokenInformation(token, TokenCapabilities, token_data, sizeof(token_data), &size)) { CloseHandle(token); fail(25); }
  TOKEN_GROUPS *capabilities = (TOKEN_GROUPS *) token_data;
  PSID registry = NULL;
  if (!ConvertStringSidToSidW(L"S-1-15-3-1024-1065365936-1281604716-3511738428-1654721687-432734479-3232135806-4053264122-3456934681", &registry)) {
    CloseHandle(token); fail(26);
  }
  append("{\"appContainer\":"); number(app_container); append(",\"lpac\":"); number((DWORD) lpac(token));
  append(",\"capabilityCount\":"); number(capabilities->GroupCount);
  append(",\"onlyRegistryRead\":"); number(capabilities->GroupCount == 1 && EqualSid(capabilities->Groups[0].Sid, registry));
  append(",\"privateRead\":"); number(registry_access(key, KEY_QUERY_VALUE));
  append(",\"privateWrite\":"); number(registry_access(key, KEY_SET_VALUE));
  append(",\"persistentEnvironmentRead\":"); number(registry_access(environment, KEY_QUERY_VALUE)); append("}\n");
  LocalFree(registry); CloseHandle(token); write_bytes(output, (DWORD) output_length); fail(0);
}
