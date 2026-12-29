package app.petros.call;

interface IHelperService {
    void configure(String cloudUrl, String localUrl, String deviceId, String secret) = 1;
    void startBridge() = 2;
    void stopBridge() = 3;
    boolean isBridgeRunning() = 4;
    int[] measureCall(int durationMs) = 5;
    String info() = 6;
    void destroy() = 16777114;
}
