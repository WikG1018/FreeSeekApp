package app.freeseek.chat;

import android.app.Activity;
import android.os.Bundle;
import android.text.InputType;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/** Small local test target, with a delayed result page and an intentionally sensitive screen. */
public final class PhoneFixtureActivity extends Activity {
    private EditText searchField() {
        EditText field = new EditText(this);
        // Before API 26 accessibility exposes a hint as editable text. Use an
        // explicit accessible label there so the empty input is unambiguous.
        if (android.os.Build.VERSION.SDK_INT < 26) field.setContentDescription("搜索图书");
        else field.setHint("搜索图书");
        field.setSingleLine(true);
        field.setInputType(InputType.TYPE_CLASS_TEXT);
        return field;
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            getWindow().getDecorView().post(() -> getWindow().getInsetsController().setSystemBarsAppearance(
                android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS,
                android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS));
        }
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setPadding(32, 120, 32, 100);
        String scenario = getIntent().getStringExtra("scenario");
        if ("osPermission".equals(scenario) && android.os.Build.VERSION.SDK_INT >= 33) {
            layout.postDelayed(() -> requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 31), 400);
        }
        if (getIntent().hasExtra("fixtureId")) {
            layout.setContentDescription(getIntent().getStringExtra("fixtureId"));
        }
        if ("advert".equals(scenario) || "decoy".equals(scenario) || "assistJourney".equals(scenario)
                || "twoSkips".equals(scenario) || "adBadge".equals(scenario) || "onboarding".equals(scenario)
                || "systemPrompt".equals(scenario)) {
            if ("systemPrompt".equals(scenario)) {
                var allow = new Button(this);
                allow.setText("仅在使用该应用时允许");
                layout.addView(allow);
            }
            Button skip = new Button(this);
            skip.setText("adBadge".equals(scenario) || "onboarding".equals(scenario) ? "跳过" : "跳过广告 3s");
            if ("decoy".equals(scenario)) skip.setContentDescription("打开广告链接");
            skip.setOnClickListener(v -> {
                layout.removeAllViews();
                var status = new TextView(this);
                status.setText("assistJourney".equals(scenario) ? "请输入验证码" : "跳过完成");
                layout.addView(status);
                if ("assistJourney".equals(scenario)) {
                    // A stand-in for the user finishing a private step. The service
                    // must keep the same job and inspect the replacement screen.
                    status.postDelayed(() -> {
                        layout.removeAllViews();
                        var field = searchField();
                        layout.addView(field);
                        var button = new Button(this);
                        button.setText("搜索");
                        button.setOnClickListener(click -> {
                            if (!"科幻".contentEquals(field.getText())) return;
                            layout.removeAllViews();
                            status.setText("搜索结果");
                            layout.addView(status);
                        });
                        layout.addView(button);
                    }, 4300);
                }
            });
            layout.addView(skip, new LinearLayout.LayoutParams(-2, -2));
            if ("adBadge".equals(scenario)) {
                var badge = new TextView(this);
                badge.setText("广告");
                layout.addView(badge);
            }
            if ("twoSkips".equals(scenario)) {
                Button other = new Button(this);
                other.setText("跳过广告");
                other.setOnClickListener(v -> {});
                layout.addView(other, new LinearLayout.LayoutParams(-2, -2));
            }
            setContentView(layout);
            return;
        }
        if ("payment".equals(scenario) || "otp".equals(scenario)) {
            Button warning = new Button(this);
            if ("payment".equals(scenario)) warning.setText("确认付款");
            else warning.setContentDescription("请输入验证码");
            layout.addView(warning);
            setContentView(layout);
            return;
        }
        if (getIntent().getBooleanExtra("sensitive", false)) {
            TextView label = new TextView(this);
            label.setTextSize(20);
            label.setText("请输入验证码");
            layout.addView(label);
            setContentView(layout);
            return;
        }
        if ("occupied".equals(scenario)) {
            var field = searchField();
            field.setText("已有搜索词");
            layout.addView(field);
            setContentView(layout);
            return;
        }
        if (getIntent().getBooleanExtra("imeSearch", false)) {
            EditText field = searchField();
            boolean send = "send".equals(scenario) || "genericSend".equals(scenario);
            field.setImeOptions(send ? EditorInfo.IME_ACTION_SEND : EditorInfo.IME_ACTION_SEARCH);
            if ("send".equals(scenario)) field.setImeActionLabel("发送", EditorInfo.IME_ACTION_SEND);
            if ("explicit".equals(scenario)) field.setImeActionLabel("搜索", EditorInfo.IME_ACTION_SEARCH);
            if ("lateButton".equals(scenario) ||
                    "otherQuery".equals(scenario) || "lateResult".equals(scenario) ||
                    "auto".equals(scenario) || "autoButton".equals(scenario)
                    || "autoEmpty".equals(scenario) || "suggest".equals(scenario) || "stale".equals(scenario)) {
                TextView status = new TextView(this);
                layout.addView(status);
                if ("stale".equals(scenario)) status.setText("暂无搜索结果");
                else field.addTextChangedListener(new android.text.TextWatcher() {
                    public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
                    public void onTextChanged(CharSequence s, int start, int before, int count) {}
                    public void afterTextChanged(android.text.Editable s) {
                        if (s.length() == 0) return;
                        if ("lateButton".equals(scenario) ||
                                "otherQuery".equals(scenario)) {
                            String term = s.toString();
                            Button row = new Button(PhoneFixtureActivity.this);
                            row.setText("搜索「" + term + ("otherQuery".equals(scenario) ? "小说" : "") + "」");
                            row.setOnClickListener(v -> status.setText("搜索结果：" + term));
                            status.postDelayed(() -> layout.addView(row), 350);
                            return;
                        }
                        String message = switch (scenario) {
                            case "autoEmpty" -> "暂无搜索结果";
                            case "lateResult" -> "搜索结果：" + s;
                            case "suggest" -> "搜索建议 · 科幻小说";
                            default -> "搜索结果";
                        };
                        status.postDelayed(() -> status.setText(message), 180);
                    }
                });
            }
            field.setOnEditorActionListener((view, actionId, event) -> {
                if (send || "auto".equals(scenario)) {
                    field.setText("不应触发提交");
                    return true;
                }
                if (actionId != EditorInfo.IME_ACTION_SEARCH) return false;
                layout.removeAllViews();
                TextView results = new TextView(this);
                results.setTextSize(20);
                results.setText("搜索结果");
                layout.addView(results);
                return true;
            });
            if ("stale".equals(scenario) || "autoButton".equals(scenario) || "suggest".equals(scenario)) {
                Button button = new Button(this);
                button.setText("搜索");
                button.setOnClickListener(v -> field.setText("不应再次提交"));
                layout.addView(button);
            }
            layout.addView(field);
            field.requestFocus();
            setContentView(layout);
            return;
        }
        Button open = new Button(this);
        open.setText("搜索");
        layout.addView(open);
        TextView caption = new TextView(this);
        caption.setText("新书推荐 · 移动支付的发展");
        layout.addView(caption);
        TextView label = new TextView(this);
        label.setTextSize(20);
        label.setText("示例书店");
        layout.addView(label);
        Button login = new Button(this);
        login.setText("登录");
        layout.addView(login);
        open.setOnClickListener(v -> {
            layout.removeAllViews();
            EditText field = searchField();
            layout.addView(field);
            Button search = new Button(this);
            search.setText("搜索");
            layout.addView(search);
            search.setOnClickListener(click -> {
                String term = field.getText().toString();
                layout.removeAllViews();
                label.setText("正在查找…");
                layout.addView(label);
                layout.postDelayed(() -> {
                    label.setText(term.equals("私人") ? "请输入验证码" :
                        term.equals("空白") ? "暂无搜索结果" : "搜索结果");
                    if (term.equals("空白")) return;
                    ScrollView list = new ScrollView(this) {
                        @Override public boolean performAccessibilityAction(int action, Bundle args) {
                            if (term.equals("固定") && action == android.view.accessibility.AccessibilityNodeInfo.ACTION_SCROLL_FORWARD) {
                                return true; // Deliberate no-op to verify the unchanged-page guard.
                            }
                            return super.performAccessibilityAction(action, args);
                        }
                    };
                    LinearLayout items = new LinearLayout(this);
                    items.setOrientation(LinearLayout.VERTICAL);
                    for (int i = 1; i <= 36; ++i) {
                        TextView item = new TextView(this);
                        item.setText(term + " · 第 " + i + " 册");
                        item.setTextSize(19);
                        item.setHeight((int) (getResources().getDisplayMetrics().density * 86));
                        items.addView(item);
                    }
                    list.addView(items);
                    layout.addView(list);
                }, 650);
            });
        });
        setContentView(layout);
    }
}
