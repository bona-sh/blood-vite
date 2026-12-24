/* When a process began, in seconds since 1970, or 0. What `ps -o lstart` reads, without starting ps. */
#include <stdint.h>
#ifdef __APPLE__
#include <sys/sysctl.h>
#endif

int64_t blood_vite_started(uint64_t pid) {
#ifdef __APPLE__
    struct kinfo_proc info;
    size_t size = sizeof info;
    int name[4] = { CTL_KERN, KERN_PROC, KERN_PROC_PID, (int)pid };
    if (sysctl(name, 4, &info, &size, 0, 0) != 0 || size == 0) return 0;
    return info.kp_proc.p_starttime.tv_sec;
#else
    (void)pid;
    return 0;
#endif
}
