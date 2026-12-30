package hev.htproxy;

/**
 * JNI binding for the bundled hev-socks5-tunnel native library
 * (src/hev-jni.c registers its natives to this exact class name on load,
 * default PKGNAME/SRCNAMES hev/htproxy + TProxyService).
 */
public final class TProxyService {
    private TProxyService() {
    }

    static {
        System.loadLibrary("hev-socks5-tunnel");
    }

    public static native boolean TProxyStartService(String config_path, int fd);

    public static native boolean TProxyStopService();

    public static native boolean TProxyIsRunning();

    public static native long[] TProxyGetStats();
}
