package com.lexidesk.control;

import android.Manifest;
import android.app.Activity;
import android.bluetooth.BluetoothA2dp;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothClass;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothHeadset;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.BluetoothSocket;
import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.content.res.TypedArray;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelUuid;
import android.os.Parcelable;
import android.provider.Settings;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.lang.reflect.Method;
import java.nio.ByteBuffer;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Date;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/**
 * Lexi Control: reads the Volkano Lexi through the connection the phone already
 * has. It never scans for or pairs devices; it works from the phone's paired list.
 */
public class MainActivity extends Activity {

    private static final int REQ_PERMS = 7;
    private static final String PREFS = "lexi";
    private static final String KEY_ADDR = "device_address";
    // Hidden but long-standing Android broadcast for headset battery reports.
    private static final String ACTION_BATTERY = "android.bluetooth.device.action.BATTERY_LEVEL_CHANGED";
    private static final String EXTRA_BATTERY = "android.bluetooth.device.extra.BATTERY_LEVEL";
    private static final String BASE = "-0000-1000-8000-00805f9b34fb";
    private static final String GAIA = "00001107-d102-11e1-9b23-00025b00a5a5";

    private BluetoothAdapter adapter;
    private BluetoothDevice device;
    private BluetoothA2dp a2dp;
    private BluetoothHeadset headset;
    private boolean receiverOn;
    private boolean probing;
    private volatile CountDownLatch uuidLatch;
    private volatile ParcelUuid[] sdpResult;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final ExecutorService connector = Executors.newCachedThreadPool();

    private int accent;
    private int secondary;
    private TextView deviceName;
    private TextView deviceSub;
    private TextView musicState;
    private TextView callState;
    private TextView batteryState;
    private TextView notice;
    private LinearLayout pickList;
    private Button changeButton;
    private Button probeButton;
    private TextView verdictTitle;
    private TextView verdictBody;
    private LinearLayout reportActions;
    private TextView reportView;
    private String lastReport = "";

    // ---------------------------------------------------------------- lifecycle

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        accent = attrColor(android.R.attr.colorAccent, 0xFFB45309);
        secondary = attrColor(android.R.attr.textColorSecondary, 0xFF666666);
        buildUi();

        BluetoothManager bm = getSystemService(BluetoothManager.class);
        adapter = bm == null ? null : bm.getAdapter();
        if (adapter == null) {
            deviceName.setText("This phone has no Bluetooth");
            probeButton.setEnabled(false);
            return;
        }
        if (hasPermission()) start();
        else askPermission();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (device != null) refresh();
    }

    @Override
    protected void onDestroy() {
        if (receiverOn) {
            try { unregisterReceiver(receiver); } catch (Exception ignored) { }
        }
        if (adapter != null) {
            if (a2dp != null) adapter.closeProfileProxy(BluetoothProfile.A2DP, a2dp);
            if (headset != null) adapter.closeProfileProxy(BluetoothProfile.HEADSET, headset);
        }
        worker.shutdownNow();
        connector.shutdownNow();
        super.onDestroy();
    }

    // -------------------------------------------------------------- permission

    private boolean hasPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true;
        return checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED;
    }

    private void askPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            requestPermissions(new String[] { Manifest.permission.BLUETOOTH_CONNECT }, REQ_PERMS);
        }
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        super.onRequestPermissionsResult(code, perms, results);
        if (code != REQ_PERMS) return;
        if (hasPermission()) {
            start();
            return;
        }
        deviceName.setText("Nearby devices permission needed");
        showNotice("Lexi Control needs the Nearby devices permission to read your headphones. "
                + "It does not search for or pair devices. It only reads the connection your phone already has.");
        pickList.removeAllViews();
        pickList.addView(button("Allow Nearby devices", v -> {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                    && !shouldShowRequestPermissionRationale(Manifest.permission.BLUETOOTH_CONNECT)) {
                // Denied twice: Android only lets the user change it in settings now.
                startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.fromParts("package", getPackageName(), null)));
            } else {
                askPermission();
            }
        }, true));
    }

    // ------------------------------------------------------------ connection

    private void start() {
        registerReceivers();
        if (!adapter.isEnabled()) {
            deviceName.setText("Bluetooth is off");
            deviceSub.setText("");
            showNotice("Turn Bluetooth on and Lexi Control picks up your headphones on its own.");
            return;
        }
        hideNotice();
        connectProfiles();
        chooseDevice();
    }

    private void connectProfiles() {
        try {
            if (a2dp == null) adapter.getProfileProxy(this, profiles, BluetoothProfile.A2DP);
            if (headset == null) adapter.getProfileProxy(this, profiles, BluetoothProfile.HEADSET);
        } catch (SecurityException ignored) { }
    }

    private final BluetoothProfile.ServiceListener profiles = new BluetoothProfile.ServiceListener() {
        @Override
        public void onServiceConnected(int profile, BluetoothProfile proxy) {
            if (profile == BluetoothProfile.A2DP) a2dp = (BluetoothA2dp) proxy;
            else if (profile == BluetoothProfile.HEADSET) headset = (BluetoothHeadset) proxy;
            if (device == null) chooseDevice();
            else refresh();
        }

        @Override
        public void onServiceDisconnected(int profile) {
            if (profile == BluetoothProfile.A2DP) a2dp = null;
            else if (profile == BluetoothProfile.HEADSET) headset = null;
            refresh();
        }
    };

    private Set<BluetoothDevice> bonded() {
        try {
            Set<BluetoothDevice> b = adapter.getBondedDevices();
            return b == null ? Collections.emptySet() : b;
        } catch (SecurityException e) {
            return Collections.emptySet();
        }
    }

    /** Picks the Lexi from the phone's paired devices: no scanning, no pairing. */
    private void chooseDevice() {
        Set<BluetoothDevice> paired = bonded();
        String saved = getSharedPreferences(PREFS, MODE_PRIVATE).getString(KEY_ADDR, null);
        BluetoothDevice pick = null;
        if (saved != null) {
            for (BluetoothDevice d : paired) if (d.getAddress().equals(saved)) pick = d;
        }
        if (pick == null) {
            List<BluetoothDevice> lexis = new ArrayList<>();
            for (BluetoothDevice d : paired) {
                if (name(d).toLowerCase(Locale.ROOT).contains("lexi")) lexis.add(d);
            }
            for (BluetoothDevice d : lexis) {
                if (isConnected(d)) { pick = d; break; }
            }
            if (pick == null && !lexis.isEmpty()) pick = lexis.get(0);
        }
        if (pick != null) setDevice(pick, false);
        else showPicker(paired);
    }

    private void showPicker(Set<BluetoothDevice> paired) {
        device = null;
        deviceName.setText("Pick your headphones");
        deviceSub.setText("");
        changeButton.setVisibility(View.GONE);
        pickList.removeAllViews();
        if (paired.isEmpty()) {
            showNotice("This phone has no paired Bluetooth devices. Pair the Lexi in Bluetooth settings once, then come back.");
            return;
        }
        showNotice("None of your paired devices has “Lexi” in its name. Tap your headphones below.");
        List<BluetoothDevice> sorted = new ArrayList<>(paired);
        Collections.sort(sorted, (a, b) -> {
            int ca = isAudio(a) ? 0 : 1, cb = isAudio(b) ? 0 : 1;
            return ca != cb ? ca - cb : name(a).compareToIgnoreCase(name(b));
        });
        for (BluetoothDevice d : sorted) {
            String label = name(d).isEmpty() ? d.getAddress() : name(d);
            if (isConnected(d)) label += "  (connected)";
            pickList.addView(button(label, v -> setDevice(d, true), false));
        }
    }

    private void setDevice(BluetoothDevice d, boolean remember) {
        device = d;
        if (remember) {
            getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(KEY_ADDR, d.getAddress()).apply();
        }
        pickList.removeAllViews();
        hideNotice();
        changeButton.setVisibility(View.VISIBLE);
        probeButton.setEnabled(!probing);
        refresh();
    }

    private void refresh() {
        if (device == null) return;
        String n = name(device);
        deviceName.setText(n.isEmpty() ? "Unnamed headphones" : n);
        boolean on = isConnected(device);
        deviceSub.setText(on ? "Connected to this phone" : "Paired with this phone, not connected right now");
        setState(musicState, a2dp);
        setState(callState, headset);
        int level = battery(device);
        batteryState.setText(level >= 0 ? level + "%" : "Not reported");
        batteryState.setTextColor(level >= 0 ? attrColor(android.R.attr.textColorPrimary, Color.BLACK) : secondary);
    }

    private void setState(TextView view, BluetoothProfile proxy) {
        int s = profileState(proxy, device);
        String text;
        switch (s) {
            case BluetoothProfile.STATE_CONNECTED: text = "Connected"; break;
            case BluetoothProfile.STATE_CONNECTING: text = "Connecting…"; break;
            case BluetoothProfile.STATE_DISCONNECTING: text = "Disconnecting…"; break;
            case -1: text = "Checking…"; break;
            default: text = "Not connected";
        }
        view.setText(text);
        view.setTextColor(s == BluetoothProfile.STATE_CONNECTED ? accent : secondary);
    }

    private static int profileState(BluetoothProfile proxy, BluetoothDevice d) {
        if (proxy == null || d == null) return -1;
        try {
            return proxy.getConnectionState(d);
        } catch (SecurityException e) {
            return BluetoothProfile.STATE_DISCONNECTED;
        }
    }

    private boolean isConnected(BluetoothDevice d) {
        return profileState(a2dp, d) == BluetoothProfile.STATE_CONNECTED
                || profileState(headset, d) == BluetoothProfile.STATE_CONNECTED;
    }

    private static boolean isAudio(BluetoothDevice d) {
        try {
            BluetoothClass c = d.getBluetoothClass();
            return c != null && c.getMajorDeviceClass() == BluetoothClass.Device.Major.AUDIO_VIDEO;
        } catch (SecurityException e) {
            return false;
        }
    }

    private static String name(BluetoothDevice d) {
        try {
            String n = d.getName();
            return n == null ? "" : n;
        } catch (SecurityException e) {
            return "";
        }
    }

    /** Android tracks headset battery reports but keeps the getter hidden; -1 when unknown. */
    private static int battery(BluetoothDevice d) {
        try {
            Method m = BluetoothDevice.class.getMethod("getBatteryLevel");
            Object v = m.invoke(d);
            return v instanceof Integer ? (Integer) v : -1;
        } catch (Throwable t) {
            return -1;
        }
    }

    // --------------------------------------------------------------- broadcasts

    private void registerReceivers() {
        if (receiverOn) return;
        IntentFilter f = new IntentFilter();
        f.addAction(BluetoothAdapter.ACTION_STATE_CHANGED);
        f.addAction(BluetoothA2dp.ACTION_CONNECTION_STATE_CHANGED);
        f.addAction(BluetoothHeadset.ACTION_CONNECTION_STATE_CHANGED);
        f.addAction(BluetoothDevice.ACTION_ACL_CONNECTED);
        f.addAction(BluetoothDevice.ACTION_ACL_DISCONNECTED);
        f.addAction(BluetoothDevice.ACTION_BOND_STATE_CHANGED);
        f.addAction(BluetoothDevice.ACTION_NAME_CHANGED);
        f.addAction(BluetoothDevice.ACTION_UUID);
        f.addAction(ACTION_BATTERY);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(receiver, f, Context.RECEIVER_EXPORTED);
        } else {
            registerReceiver(receiver, f);
        }
        receiverOn = true;
    }

    private final BroadcastReceiver receiver = new BroadcastReceiver() {
        // The typed getParcelableExtra overloads need Android 13; these work on all versions.
        @SuppressWarnings("deprecation")
        @Override
        public void onReceive(Context c, Intent i) {
            String action = i.getAction();
            if (action == null) return;
            if (BluetoothAdapter.ACTION_STATE_CHANGED.equals(action)) {
                int s = i.getIntExtra(BluetoothAdapter.EXTRA_STATE, -1);
                if (s == BluetoothAdapter.STATE_ON) start();
                else if (s == BluetoothAdapter.STATE_OFF) {
                    deviceName.setText("Bluetooth is off");
                    deviceSub.setText("");
                    showNotice("Turn Bluetooth on and Lexi Control picks up your headphones on its own.");
                }
                return;
            }
            BluetoothDevice d = i.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE);
            if (d == null) return;
            if (device == null) {
                if (BluetoothDevice.ACTION_BOND_STATE_CHANGED.equals(action)
                        || BluetoothDevice.ACTION_ACL_CONNECTED.equals(action)) chooseDevice();
                return;
            }
            if (!d.getAddress().equals(device.getAddress())) return;
            if (BluetoothDevice.ACTION_UUID.equals(action)) {
                Parcelable[] arr = i.getParcelableArrayExtra(BluetoothDevice.EXTRA_UUID);
                List<ParcelUuid> list = new ArrayList<>();
                if (arr != null) for (Parcelable p : arr) if (p instanceof ParcelUuid) list.add((ParcelUuid) p);
                sdpResult = list.toArray(new ParcelUuid[0]);
                CountDownLatch l = uuidLatch;
                if (l != null) l.countDown();
                return;
            }
            if (ACTION_BATTERY.equals(action)) {
                int level = i.getIntExtra(EXTRA_BATTERY, -1);
                if (level >= 0) batteryState.setText(level + "%");
                return;
            }
            // Profile and link changes land a moment before the proxies report them.
            main.postDelayed(MainActivity.this::refresh, 300);
            refresh();
        }
    };

    // ------------------------------------------------------- control-channel check

    private void probe() {
        if (device == null || probing) return;
        probing = true;
        probeButton.setEnabled(false);
        probeButton.setText("Checking… about a minute");
        verdictTitle.setVisibility(View.GONE);
        verdictBody.setVisibility(View.GONE);
        reportActions.setVisibility(View.GONE);
        reportView.setText("");
        final BluetoothDevice d = device;
        worker.execute(() -> {
            Result r;
            try {
                r = runProbe(d);
            } catch (Throwable t) {
                r = new Result("The check stopped", "Something went wrong: " + brief(t) + ". Try again.", lastReport);
            }
            final Result out = r;
            main.post(() -> showResult(out));
        });
    }

    private static final class Result {
        final String title, body, report;
        Result(String title, String body, String report) {
            this.title = title; this.body = body; this.report = report;
        }
    }

    private Result runProbe(BluetoothDevice d) {
        StringBuilder r = new StringBuilder();
        r.append("Lexi Control report\n");
        r.append("App ").append(versionName()).append(" | Android ").append(Build.VERSION.RELEASE)
                .append(" (API ").append(Build.VERSION.SDK_INT).append(") | ")
                .append(Build.MANUFACTURER).append(' ').append(Build.MODEL).append('\n');
        r.append("Time ").append(new SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.ROOT).format(new Date())).append("\n\n");
        r.append("Headphones: ").append(name(d)).append('\n');
        r.append("Address: ").append(d.getAddress()).append('\n');
        r.append("Bluetooth type: ").append(typeName(d)).append('\n');
        BluetoothClass bc = null;
        try { bc = d.getBluetoothClass(); } catch (SecurityException ignored) { }
        r.append("Device class: ").append(bc == null ? "unknown" : bc.toString()).append('\n');
        r.append("Music: ").append(stateWord(a2dp, d)).append(" | Calls and mic: ").append(stateWord(headset, d)).append('\n');
        int level = battery(d);
        r.append("Battery: ").append(level >= 0 ? level + "%" : "not reported").append("\n\n");

        // 1. Classic services, read from the existing link (SDP). No pairing.
        Set<String> uuids = new LinkedHashSet<>();
        try {
            ParcelUuid[] cached = d.getUuids();
            if (cached != null) for (ParcelUuid u : cached) uuids.add(u.toString().toLowerCase(Locale.ROOT));
            uuidLatch = new CountDownLatch(1);
            sdpResult = null;
            if (d.fetchUuidsWithSdp()) uuidLatch.await(8, TimeUnit.SECONDS);
            ParcelUuid[] fresh = sdpResult;
            if (fresh != null) for (ParcelUuid u : fresh) uuids.add(u.toString().toLowerCase(Locale.ROOT));
        } catch (SecurityException | InterruptedException e) {
            r.append("(service list incomplete: ").append(brief(e)).append(")\n");
        }
        r.append("CLASSIC SERVICES (").append(uuids.size()).append(")\n");
        List<String> candidates = new ArrayList<>();
        for (String u : uuids) {
            r.append("  ").append(pad(shortId(u))).append(classicLabel(u)).append('\n');
            if (isCandidate(u)) candidates.add(u);
        }
        if (uuids.isEmpty()) r.append("  none reported\n");

        // 2. Open each possible command channel over the existing link.
        //    Nothing is sent: an open channel and anything it volunteers is enough.
        r.append("\nCOMMAND CHANNEL CHECK\n");
        List<String> opened = new ArrayList<>();
        for (String u : candidates) {
            String res = tryRfcomm(d, UUID.fromString(u));
            if (!res.startsWith("opens") && !u.endsWith(BASE)) {
                // Some Android versions report custom IDs byte-reversed; try that spelling too.
                String rev = reverse(u);
                String res2 = tryRfcomm(d, UUID.fromString(rev));
                if (res2.startsWith("opens")) { u = rev; res = res2; }
                else res = res + "; reversed ID: " + res2;
            }
            r.append("  ").append(pad(shortId(u))).append(res).append('\n');
            if (res.startsWith("opens")) opened.add(shortId(u));
        }
        if (candidates.isEmpty()) r.append("  no possible command channels listed\n");

        // 3. Bluetooth LE services on the same headphones. Discovery only, no reads,
        //    so Android has no reason to ask for pairing.
        r.append("\nBLUETOOTH LE SERVICES\n");
        List<String> privateLe = new ArrayList<>();
        r.append(probeGatt(d, privateLe));

        String title, body;
        if (!opened.isEmpty()) {
            title = "Command channel found";
            body = "The Lexi opened " + String.join(", ", opened)
                    + " over the connection your phone already has. Share the report: its commands are the next step towards ANC, mic and connection controls.";
        } else if (!privateLe.isEmpty()) {
            title = "Bluetooth LE command channel found";
            body = "The Lexi offers " + String.join(", ", privateLe)
                    + " over Bluetooth LE. Share the report: its commands are the next step towards ANC, mic and connection controls.";
        } else if (!candidates.isEmpty()) {
            title = "Possible channel, but it stayed shut";
            body = "The Lexi lists a channel that could carry commands but would not open it. Share the report so the next build can try a different way in.";
        } else {
            title = "No command channel";
            body = "The Lexi only offers the standard music, call and button services. With no command channel, no app can switch its ANC, mic or connections. Those stay on the headphones' buttons.";
        }
        r.append("\nRESULT: ").append(title).append('\n');
        return new Result(title, body, r.toString());
    }

    private String tryRfcomm(BluetoothDevice d, UUID uuid) {
        BluetoothSocket s = null;
        try {
            s = d.createRfcommSocketToServiceRecord(uuid);
            final BluetoothSocket sock = s;
            Future<Object> f = connector.submit(() -> { sock.connect(); return null; });
            try {
                f.get(12, TimeUnit.SECONDS);
            } catch (TimeoutException e) {
                return "no answer in 12 s";
            } catch (ExecutionException e) {
                return "shut (" + brief(e.getCause()) + ")";
            }
            InputStream in = sock.getInputStream();
            ByteArrayOutputStream got = new ByteArrayOutputStream();
            long end = System.currentTimeMillis() + 1500;
            while (System.currentTimeMillis() < end && got.size() < 256) {
                int n = in.available();
                if (n > 0) {
                    byte[] buf = new byte[Math.min(n, 256)];
                    int k = in.read(buf);
                    if (k > 0) got.write(buf, 0, k);
                } else {
                    Thread.sleep(100);
                }
            }
            return "opens" + (got.size() > 0 ? ", and it sent: " + hex(got.toByteArray()) : ", silent until spoken to");
        } catch (Throwable t) {
            return "error (" + brief(t) + ")";
        } finally {
            if (s != null) {
                try { s.close(); } catch (Exception ignored) { }
            }
        }
    }

    private String probeGatt(BluetoothDevice d, List<String> privateLe) {
        final StringBuffer out = new StringBuffer();
        final CountDownLatch done = new CountDownLatch(1);
        BluetoothGattCallback cb = new BluetoothGattCallback() {
            @Override
            public void onConnectionStateChange(BluetoothGatt g, int status, int newState) {
                if (newState == BluetoothProfile.STATE_CONNECTED) {
                    boolean started = false;
                    try { started = g.discoverServices(); } catch (SecurityException ignored) { }
                    if (!started) {
                        out.append("  connected, but Android would not list the services\n");
                        done.countDown();
                    }
                } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                    if (out.length() == 0) {
                        out.append("  not reachable over Bluetooth LE at this address (status ").append(status).append(")\n");
                    }
                    done.countDown();
                }
            }

            @Override
            public void onServicesDiscovered(BluetoothGatt g, int status) {
                List<BluetoothGattService> services = g.getServices();
                if (services == null || services.isEmpty()) out.append("  connected, no services listed\n");
                else for (BluetoothGattService s : services) {
                    String id = s.getUuid().toString().toLowerCase(Locale.ROOT);
                    String label = leLabel(id);
                    if (label.startsWith("Private") || label.startsWith("Company") || label.contains("control channel")) {
                        privateLe.add(shortId(id));
                    }
                    out.append("  ").append(pad(shortId(id))).append(label).append('\n');
                    for (BluetoothGattCharacteristic c : s.getCharacteristics()) {
                        out.append("      ").append(pad(shortId(c.getUuid().toString().toLowerCase(Locale.ROOT))))
                                .append(props(c.getProperties())).append('\n');
                    }
                }
                done.countDown();
            }
        };
        BluetoothGatt gatt = null;
        try {
            gatt = d.connectGatt(this, false, cb, BluetoothDevice.TRANSPORT_LE);
            if (!done.await(20, TimeUnit.SECONDS) && out.length() == 0) {
                out.append("  no answer over Bluetooth LE in 20 s\n");
            }
        } catch (Throwable t) {
            out.append("  error (").append(brief(t)).append(")\n");
        } finally {
            if (gatt != null) {
                try { gatt.disconnect(); gatt.close(); } catch (Throwable ignored) { }
            }
        }
        return out.toString();
    }

    private void showResult(Result r) {
        probing = false;
        probeButton.setText("Check again");
        probeButton.setEnabled(device != null);
        lastReport = r.report;
        verdictTitle.setText(r.title);
        verdictBody.setText(r.body);
        verdictTitle.setVisibility(View.VISIBLE);
        verdictBody.setVisibility(View.VISIBLE);
        reportView.setText(r.report);
        reportActions.setVisibility(View.VISIBLE);
        refresh();
    }

    private void copyReport() {
        ClipboardManager cm = getSystemService(ClipboardManager.class);
        if (cm == null || lastReport.isEmpty()) return;
        cm.setPrimaryClip(ClipData.newPlainText("Lexi Control report", lastReport));
        Toast.makeText(this, "Report copied", Toast.LENGTH_SHORT).show();
    }

    private void shareReport() {
        if (lastReport.isEmpty()) return;
        Intent send = new Intent(Intent.ACTION_SEND);
        send.setType("text/plain");
        send.putExtra(Intent.EXTRA_SUBJECT, "Lexi Control report");
        send.putExtra(Intent.EXTRA_TEXT, lastReport);
        startActivity(Intent.createChooser(send, "Share report"));
    }

    // --------------------------------------------------------------- labelling

    private static boolean isBase(String u) {
        return u.startsWith("0000") && u.endsWith(BASE);
    }

    private static int id16(String u) {
        return Integer.parseInt(u.substring(4, 8), 16);
    }

    private static String shortId(String u) {
        return isBase(u) ? u.substring(4, 8).toUpperCase(Locale.ROOT) : u;
    }

    /** Anything that is not a standard music, call or remote-control profile. */
    private static boolean isCandidate(String u) {
        if (!isBase(u)) return true;
        int id = id16(u);
        return id == 0x1101 || id < 0x1100 || id > 0x12ff;
    }

    private static String classicLabel(String u) {
        if (u.equals(GAIA)) return "Qualcomm GAIA command channel";
        if (!isBase(u)) return "Private service (possible command channel)";
        switch (id16(u)) {
            case 0x1101: return "Serial port (a common command channel)";
            case 0x1108: return "Headset (calls)";
            case 0x110a: return "Audio source";
            case 0x110b: return "Audio sink (music)";
            case 0x110c: return "Remote control target";
            case 0x110d: return "Advanced audio";
            case 0x110e: return "Remote control (play, pause, skip)";
            case 0x110f: return "Remote control controller";
            case 0x1112: return "Headset gateway";
            case 0x111e: return "Hands-free (calls and mic)";
            case 0x111f: return "Hands-free gateway";
            case 0x1131: return "Headset";
            case 0x1200: return "Device ID";
            case 0x1203: return "Generic audio";
            default: return isCandidate(u) ? "Private service (possible command channel)" : "Standard service";
        }
    }

    private static String leLabel(String u) {
        if (u.equals("5052494d-2dab-0341-6972-6f6861424c45")) return "Private control channel, Airoha style";
        if (u.equals("00001100-d102-11e1-9b23-00025b00a5a5")) return "Private control channel, Qualcomm GAIA";
        if (!isBase(u)) return "Private service";
        int id = id16(u);
        switch (id) {
            case 0x1800: return "Generic access";
            case 0x1801: return "Generic attribute";
            case 0x180a: return "Device information";
            case 0x180f: return "Battery";
            case 0x1844: return "Volume control (LE Audio)";
            case 0x184e: return "Audio stream control (LE Audio)";
            case 0x1850: return "Audio capabilities (LE Audio)";
            case 0xfe2c: return "Google Fast Pair";
            case 0xae00: return "Private control channel, Jieli style";
            default:
                if (id >= 0x1800 && id <= 0x18ff) return "Standard service";
                if (id >= 0xfd00 && id <= 0xfeff) return "Company service";
                return "Private service";
        }
    }

    private static String props(int p) {
        List<String> out = new ArrayList<>();
        if ((p & BluetoothGattCharacteristic.PROPERTY_READ) != 0) out.add("read");
        if ((p & BluetoothGattCharacteristic.PROPERTY_WRITE) != 0) out.add("write");
        if ((p & BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0) out.add("write (no reply)");
        if ((p & BluetoothGattCharacteristic.PROPERTY_NOTIFY) != 0) out.add("notify");
        if ((p & BluetoothGattCharacteristic.PROPERTY_INDICATE) != 0) out.add("indicate");
        return out.isEmpty() ? "-" : String.join(" | ", out);
    }

    private static String typeName(BluetoothDevice d) {
        try {
            switch (d.getType()) {
                case BluetoothDevice.DEVICE_TYPE_CLASSIC: return "classic";
                case BluetoothDevice.DEVICE_TYPE_LE: return "LE only";
                case BluetoothDevice.DEVICE_TYPE_DUAL: return "classic and LE";
                default: return "unknown";
            }
        } catch (SecurityException e) {
            return "unknown";
        }
    }

    private static String stateWord(BluetoothProfile proxy, BluetoothDevice d) {
        int s = profileState(proxy, d);
        return s == BluetoothProfile.STATE_CONNECTED ? "connected" : s == -1 ? "unknown" : "not connected";
    }

    private static String reverse(String u) {
        UUID x = UUID.fromString(u);
        byte[] b = ByteBuffer.allocate(16).putLong(x.getMostSignificantBits()).putLong(x.getLeastSignificantBits()).array();
        for (int i = 0; i < 8; i++) { byte t = b[i]; b[i] = b[15 - i]; b[15 - i] = t; }
        ByteBuffer bb = ByteBuffer.wrap(b);
        return new UUID(bb.getLong(), bb.getLong()).toString();
    }

    private static String hex(byte[] b) {
        StringBuilder s = new StringBuilder();
        for (byte x : b) s.append(String.format(Locale.ROOT, "%02x ", x));
        return s.toString().trim();
    }

    private static String pad(String s) {
        StringBuilder b = new StringBuilder(s);
        while (b.length() < 6) b.append(' ');
        return b.append("  ").toString();
    }

    private static String brief(Throwable t) {
        if (t == null) return "unknown";
        String m = t.getMessage();
        return t.getClass().getSimpleName() + (m == null ? "" : ": " + m);
    }

    private String versionName() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "?";
        }
    }

    // --------------------------------------------------------------------- UI

    private void buildUi() {
        ScrollView scroll = new ScrollView(this);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(dp(20), dp(8), dp(20), dp(36));
        scroll.addView(root);
        setContentView(scroll);

        root.addView(heading("HEADPHONES"));
        deviceName = text("Looking for your Lexi…", 24, true);
        root.addView(deviceName);
        deviceSub = text("", 14, false);
        deviceSub.setTextColor(secondary);
        root.addView(deviceSub);

        LinearLayout rows = new LinearLayout(this);
        rows.setOrientation(LinearLayout.VERTICAL);
        rows.setPadding(0, dp(12), 0, 0);
        musicState = row(rows, "Music");
        callState = row(rows, "Calls and mic");
        batteryState = row(rows, "Battery");
        root.addView(rows);

        notice = text("", 15, false);
        notice.setPadding(0, dp(12), 0, dp(4));
        notice.setVisibility(View.GONE);
        root.addView(notice);
        pickList = new LinearLayout(this);
        pickList.setOrientation(LinearLayout.VERTICAL);
        root.addView(pickList);

        LinearLayout links = new LinearLayout(this);
        links.setOrientation(LinearLayout.HORIZONTAL);
        links.setPadding(0, dp(10), 0, 0);
        links.addView(button("Bluetooth settings", v -> startActivity(new Intent(Settings.ACTION_BLUETOOTH_SETTINGS)), false));
        changeButton = button("Other headphones", v -> showPicker(bonded()), false);
        changeButton.setVisibility(View.GONE);
        links.addView(changeButton);
        root.addView(links);

        root.addView(heading("CONTROLS"));
        TextView explain = text("Switching ANC, the mic and which phones are connected needs a command channel into the headphones. "
                + "Volkano's app only uses it on VolkanoX models. This check looks for one on your Lexi, over the connection your phone already has. "
                + "Music may pause for a second while it runs.", 15, false);
        root.addView(explain);
        probeButton = button("Find command channel", v -> probe(), true);
        probeButton.setEnabled(false);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(12);
        probeButton.setLayoutParams(lp);
        root.addView(probeButton);

        verdictTitle = text("", 19, true);
        verdictTitle.setPadding(0, dp(16), 0, dp(2));
        verdictTitle.setVisibility(View.GONE);
        root.addView(verdictTitle);
        verdictBody = text("", 15, false);
        verdictBody.setVisibility(View.GONE);
        root.addView(verdictBody);

        reportActions = new LinearLayout(this);
        reportActions.setOrientation(LinearLayout.HORIZONTAL);
        reportActions.setPadding(0, dp(8), 0, dp(4));
        reportActions.addView(button("Copy report", v -> copyReport(), false));
        reportActions.addView(button("Share report", v -> shareReport(), false));
        reportActions.setVisibility(View.GONE);
        root.addView(reportActions);

        reportView = text("", 12, false);
        reportView.setTypeface(Typeface.MONOSPACE);
        reportView.setTextIsSelectable(true);
        root.addView(reportView);

        TextView foot = text("Unofficial app. Not made by or affiliated with Volkano. Version " + versionName(), 12, false);
        foot.setTextColor(secondary);
        foot.setPadding(0, dp(28), 0, 0);
        root.addView(foot);
    }

    private TextView heading(String s) {
        TextView t = text(s, 12, true);
        t.setTextColor(secondary);
        t.setLetterSpacing(0.09f);
        t.setPadding(0, dp(24), 0, dp(6));
        return t;
    }

    private TextView row(LinearLayout parent, String label) {
        LinearLayout line = new LinearLayout(this);
        line.setOrientation(LinearLayout.HORIZONTAL);
        line.setGravity(Gravity.CENTER_VERTICAL);
        line.setPadding(0, dp(8), 0, dp(8));
        TextView l = text(label, 16, false);
        line.addView(l, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        TextView v = text("—", 16, true);
        v.setTextColor(secondary);
        line.addView(v);
        parent.addView(line);
        View rule = new View(this);
        rule.setBackgroundColor((secondary & 0x00FFFFFF) | 0x33000000);
        parent.addView(rule, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, Math.max(1, dp(1) / 2)));
        return v;
    }

    private TextView text(String s, float sp, boolean bold) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(attrColor(android.R.attr.textColorPrimary, Color.BLACK));
        t.setLineSpacing(0, 1.15f);
        if (bold) t.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        return t;
    }

    private Button button(String label, View.OnClickListener click, boolean primary) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setOnClickListener(click);
        if (primary) {
            b.setBackgroundTintList(ColorStateList.valueOf(accent));
            b.setTextColor(luminance(accent) > 0.5 ? Color.BLACK : Color.WHITE);
        }
        return b;
    }

    private void showNotice(String s) {
        notice.setText(s);
        notice.setVisibility(View.VISIBLE);
    }

    private void hideNotice() {
        notice.setVisibility(View.GONE);
    }

    private int attrColor(int attr, int fallback) {
        TypedArray a = obtainStyledAttributes(new int[] { attr });
        try {
            return a.getColor(0, fallback);
        } finally {
            a.recycle();
        }
    }

    private static double luminance(int c) {
        return (0.2126 * Color.red(c) + 0.7152 * Color.green(c) + 0.0722 * Color.blue(c)) / 255.0;
    }

    private int dp(int v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()));
    }
}
