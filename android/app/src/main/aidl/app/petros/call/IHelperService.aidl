package app.petros.call;

interface IHelperService {
    void configure(String cloudUrl, String localUrl, String deviceId, String secret);
    void startBridge();
    void stopBridge();
    boolean isBridgeRunning();
    int[] measureCall(int durationMs);
    String info();
}
