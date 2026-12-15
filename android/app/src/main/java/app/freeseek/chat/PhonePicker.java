package app.freeseek.chat;

import android.app.Activity;
import android.graphics.Typeface;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.BaseAdapter;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.ScrollView;
import android.widget.TextView;

/** The user chooses the actual app. The agent's suggested name only changes local sorting. */
final class PhonePicker {
    final LinearLayout layout;
    private final ListView list;
    private final Activity activity;
    private final int ink, primary, secondary;
    int selected = -1;

    PhonePicker(Activity activity, String suggestion, PhoneFlow task, boolean zh, String[] apps) {
        this.activity = activity;
        ink = AppearancePlugin.themeColor(activity, R.attr.freeseekLaunchInk, R.color.freeseek_launch_ink);
        int surface = AppearancePlugin.themeColor(activity, android.R.attr.windowBackground, R.color.freeseek_launch_surface);
        boolean dark = android.graphics.Color.red(surface) < 128;
        primary = dark ? 0xfff2f3f5 : 0xff191b20;
        secondary = dark ? 0xffc4c5cb : 0xff5f636c;
        layout = new LinearLayout(activity);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setPadding(dp(14), dp(16), dp(14), 0);
        String title = task == null ? (zh ? "选择要打开的应用" : "Choose an app")
            : (zh ? "只在选中的应用里操作" : "Only in the app you select");
        TextView heading = text(title, 18, primary);
        heading.setTypeface(null, Typeface.BOLD);
        heading.setPadding(dp(8), 0, dp(8), dp(6));
        layout.addView(heading);
        ScrollView scroll = new ScrollView(activity);
        String description = task == null ? (zh ? "想打开「" + suggestion + "」" : "Suggested app · " + suggestion)
            : task.preview(zh) + (task.mode.equals("search")
                ? (zh ? "\n需要时会核对搜索框的回车键，只执行搜索。" :
                        "\nIf needed, FreeSeek checks the field’s action key and only submits Search.") : "")
            + (zh ? "\n完成后自动停止。遇到登录、付款等操作，请你接手。"
                : "\nStops when done. Sign-in, payments and private steps are left to you.");
        TextView detail = text(description, 14, secondary);
        detail.setLineSpacing(dp(3), 1);
        detail.setPadding(dp(8), 0, dp(8), dp(10));
        scroll.addView(detail);
        int height = activity.getResources().getDisplayMetrics().heightPixels;
        int width = Math.min(dp(420), Math.round(activity.getResources().getDisplayMetrics().widthPixels * .90f));
        detail.measure(View.MeasureSpec.makeMeasureSpec(width - dp(28), View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED));
        int header = Math.min(detail.getMeasuredHeight(), height / 4);
        layout.addView(scroll, new LinearLayout.LayoutParams(-1, header));
        list = new ListView(activity);
        list.setDividerHeight(0);
        list.setChoiceMode(ListView.CHOICE_MODE_SINGLE);
        list.setAdapter(new BaseAdapter() {
            @Override public int getCount() { return apps.length; }
            @Override public Object getItem(int i) { return apps[i]; }
            @Override public long getItemId(int i) { return i; }
            @Override public View getView(int index, View old, ViewGroup parent) {
                String[] parts = apps[index].split("\n", 2);
                boolean checked = selected == index;
                LinearLayout row = new LinearLayout(activity);
                row.setGravity(Gravity.CENTER_VERTICAL);
                row.setMinimumHeight(dp(58));
                row.setPadding(dp(10), dp(7), dp(10), dp(7));
                var background = new android.graphics.drawable.GradientDrawable();
                background.setColor(checked ? ((ink & 0xffffff) | 0x19000000) : 0);
                background.setCornerRadius(dp(12));
                row.setBackground(background);
                LinearLayout lines = new LinearLayout(activity);
                lines.setOrientation(LinearLayout.VERTICAL);
                TextView name = text(parts[0], 16, checked ? ink : primary);
                name.setMaxLines(2);
                name.setEllipsize(TextUtils.TruncateAt.END);
                lines.addView(name);
                TextView pkg = text(parts[1], 12, secondary);
                pkg.setSingleLine();
                pkg.setEllipsize(TextUtils.TruncateAt.MIDDLE);
                lines.addView(pkg);
                row.addView(lines, new LinearLayout.LayoutParams(0, -2, 1));
                TextView mark = text(checked ? "✓" : "", 19, ink);
                mark.setGravity(Gravity.CENTER);
                row.addView(mark, new LinearLayout.LayoutParams(dp(30), -2));
                row.setSelected(checked);
                return row;
            }
        });
        int max = Math.min(dp(356), Math.max(dp(84), Math.round(height * .73f) - header - dp(100)));
        layout.addView(list, new LinearLayout.LayoutParams(-1, Math.min(max, apps.length * dp(74))));
    }

    private TextView text(String value, int size, int color) {
        TextView view = new TextView(activity);
        view.setText(value);
        view.setTextColor(color);
        view.setTextSize(TypedValue.COMPLEX_UNIT_SP, size);
        return view;
    }

    private int dp(int value) { return Math.round(activity.getResources().getDisplayMetrics().density * value); }

    void attach(Button start) {
        start.setEnabled(false);
        start.setAlpha(.46f);
        list.setOnItemClickListener((parent, view, index, id) -> {
            selected = index;
            list.invalidateViews();
            start.setEnabled(true);
            start.setAlpha(1f);
        });
    }
}
