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
    private Runnable completeVerification;

    @Override protected void onNewIntent(android.content.Intent intent) {
        super.onNewIntent(intent);
        if (completeVerification == null || !intent.getBooleanExtra("verified", false)
                || !java.util.Objects.equals(getIntent().getStringExtra("fixtureId"), intent.getStringExtra("fixtureId"))) return;
        var next = completeVerification;
        completeVerification = null;
        next.run();
    }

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

    private void articles(LinearLayout layout, String mode) {
        layout.removeAllViews();
        var header = new TextView(this);
        header.setText("搜索结果");
        layout.addView(header);
        if (mode.equals("readPilot")) {
            var tab = new Button(this);
            tab.setId(android.R.id.tabs);
            tab.setText("笔记");
            tab.setOnClickListener(v -> articles(layout, "readArticleTab"));
            layout.addView(tab);
            return;
        }
        var list = new LinearLayout(this) {
            @Override public CharSequence getAccessibilityClassName() { return "android.widget.ListView"; }
        };
        list.setOrientation(LinearLayout.VERTICAL);
        list.setImportantForAccessibility(android.view.View.IMPORTANT_FOR_ACCESSIBILITY_YES);
        layout.addView(list);
        for (String name : new String[]{"科幻 · 甲", "科幻 · 乙", "科幻 · 丙", "科幻 · 丁", "科幻 · 丁", "科幻 · 立即购买"}) {
            var item = new TextView(this);
            if (mode.equals("readArticleTab") && android.os.Build.VERSION.SDK_INT >= 28) item.setAccessibilityHeading(true);
            else item.setId(android.R.id.title);
            item.setText(name);
            item.setTextSize(20);
            list.addView(item);
            if (mode.equals("readChanged") && name.endsWith("甲")) {
                list.postDelayed(() -> list.removeView(item), 1750);
            }
            item.setOnClickListener(current -> {
                layout.removeAllViews();
                var title = new TextView(this);
                title.setText(mode.equals("readWrong") && name.endsWith("甲") ? "其他书" : name);
                if (android.os.Build.VERSION.SDK_INT >= 28) title.setAccessibilityHeading(true);
                layout.addView(title);
                var back = new Button(this);
                back.setText("返回列表");
                back.setOnClickListener(v -> articles(layout, mode));
                layout.addView(back);
                var extra = new TextView(this);
                extra.setText("无关评论，不能出现在正文");
                layout.addView(extra);
                var body = new TextView(this);
                body.setId(android.R.id.text2);
                String text = name.endsWith("甲") ? "首册定价 32 元。" : name.endsWith("乙") ? "第二册 45 元。" : "第三册 29 元。";
                body.setText(mode.equals("readSensitive") ? "密钥 sk-testprivate123" :
                    mode.equals("readDuplicate") ? "同一段内容" : text);
                if (mode.equals("readArticleTab")) {
                    if (name.endsWith("甲")) body.setText("这一篇没有定价");
                    else {
                        body.setText("点击展开阅读");
                        var expand = new Button(this);
                        expand.setText("展开正文");
                        expand.setOnClickListener(v -> { body.setText(text); expand.setText("收起正文"); });
                        layout.addView(expand);
                    }
                    layout.addView(body);
                } else if (mode.equals("readGraphic")) {
                    var graphic = new android.widget.ImageView(this);
                    var image = android.graphics.Bitmap.createBitmap(640,300,android.graphics.Bitmap.Config.ARGB_8888);
                    var canvas = new android.graphics.Canvas(image);
                    var paint = new android.graphics.Paint();
                    paint.setTextSize(64);
                    canvas.drawText("79 元",50,140,paint);
                    graphic.setImageBitmap(image);
                    graphic.setImportantForAccessibility(android.view.View.IMPORTANT_FOR_ACCESSIBILITY_YES);
                    layout.addView(graphic);
                } else if (mode.equals("readMore")) {
                    var scroll = new ScrollView(this);
                    var detail = new LinearLayout(this);
                    detail.setOrientation(LinearLayout.VERTICAL);
                    body.setHeight(1250);
                    detail.addView(body);
                    var foot = new TextView(this);
                    foot.setId(android.R.id.text2);
                    foot.setText("含运费");
                    foot.setHeight(280);
                    detail.addView(foot);
                    scroll.addView(detail);
                    layout.addView(scroll, new LinearLayout.LayoutParams(680,640));
                } else layout.postDelayed(() -> layout.addView(body), 750);
                if (mode.equals("readDraft")) layout.addView(new EditText(this));
            });
        }
    }

    private void browse(LinearLayout layout, String mode) {
        layout.removeAllViews();
        var intro = new TextView(this);
        intro.setText("请登录后查看更多");
        layout.addView(intro);
        var open = new Button(this);
        open.setContentDescription("放大镜");
        open.setText("放大镜");
        layout.addView(open);
        var attempts = new java.util.concurrent.atomic.AtomicInteger();
        open.setOnClickListener(v -> {
            if ("stalled".equals(mode) && attempts.getAndIncrement() == 0) return;
            layout.removeAllViews();
            var input = searchField();
            layout.addView(input);
            var send = new Button(this);
            send.setText("搜索");
            layout.addView(send);
            send.setOnClickListener(button -> {
                if (!"科幻".contentEquals(input.getText())) return;
                if (mode.startsWith("read")) { articles(layout, mode); return; }
                layout.removeAllViews();
                var head = new TextView(this);
                head.setText("搜索结果");
                layout.addView(head);
                var result = new TextView(this);
                result.setTextSize(22);
                result.setText("第 15 册");
                var card = new LinearLayout(this);
                boolean nested = mode.equals("nested");
                if (nested) {
                    card.addView(result);
                    layout.addView(card);
                } else layout.addView(result);
                if ("duplicate".equals(mode)) {
                    var another = new TextView(this);
                    another.setText("第 15 册");
                    another.setOnClickListener(v2 -> layout.removeAllViews());
                    layout.addView(another);
                }
                (nested ? card : result).setOnClickListener(item -> {
                    layout.removeAllViews();
                    var heading = new TextView(this);
                    heading.setText("wrong".equals(mode) ? "其他条目" : "第 15 册");
                    if (android.os.Build.VERSION.SDK_INT >= 28) heading.setAccessibilityHeading(true);
                    layout.addView(heading);
                    var back = new Button(this);
                    back.setText("返回");
                    back.setOnClickListener(b -> {
                        layout.removeAllViews();
                        layout.addView(head);
                        layout.addView(nested ? card : result);
                    });
                    layout.addView(back);
                    var expand = new Button(this);
                    expand.setText("展开全文");
                    expand.setOnClickListener(b -> expand.setText("收起全文"));
                    layout.addView(expand);
                });
            });
        });
    }

    // A search widget can remain on screen after filtering. Real lists also
    // expose a clickable row with separate title, timestamp and preview nodes.
    private void cardList(LinearLayout layout, String scenario) {
        var tab = new android.widget.RadioButton(this);
        tab.setChecked(true);
        tab.setText("笔记");
        layout.addView(tab);
        var list = new LinearLayout(this) {
            @Override public CharSequence getAccessibilityClassName() { return "android.widget.ListView"; }
        };
        list.setImportantForAccessibility(android.view.View.IMPORTANT_FOR_ACCESSIBILITY_YES);
        layout.addView(list);
        var row = new LinearLayout(this);
        row.setOrientation(LinearLayout.VERTICAL);
        list.addView(row);
        var title = new TextView(this);
        title.setId(android.R.id.title);
        title.setText("第 15 册");
        row.addView(title);
        var preview = new TextView(this);
        preview.setText("今天的读书记录");
        row.addView(preview);
        if ("rowWithAction".equals(scenario)) {
            var action = new Button(this);
            action.setText("分享");
            row.addView(action);
        }
        if ("rowSelection".equals(scenario)) row.setSelected(true);
        row.setOnClickListener(v -> title.setText("已打开"));
        if ("rowReused".equals(scenario)) title.postDelayed(() -> title.setText("第 16 册"), 850);
    }

    private void noteEditor(LinearLayout layout, String scenario) {
        var pin = new TextView(this);
        pin.setContentDescription("Pin");
        pin.setOnClickListener(v -> pin.setText("不应触发"));
        layout.addView(pin);
        for (String role : new String[]{"EnterTitle", "EnterBody"}) {
            var field = new EditText(this) {
                @Override public void onInitializeAccessibilityNodeInfo(android.view.accessibility.AccessibilityNodeInfo info) {
                    super.onInitializeAccessibilityNodeInfo(info);
                    info.setViewIdResourceName(getPackageName() + ":id/" + role);
                }
            };
            field.setInputType(InputType.TYPE_CLASS_TEXT);
            field.setText(role.equals("EnterTitle") ? "第 15 册" : "读书记录");
            layout.addView(field);
        }
        if ("pinInput".equals(scenario)) {
            var pass = new EditText(this);
            pass.setHint("PIN");
            pass.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_VARIATION_PASSWORD);
            layout.addView(pass);
        }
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
        if (getIntent().hasExtra("fixtureId")) {
            layout.setContentDescription(getIntent().getStringExtra("fixtureId"));
        }
        if (scenario != null && scenario.startsWith("read")) {
            setContentView(layout);
            browse(layout, scenario);
            return;
        }
        if ("searchIcon".equals(scenario)) {
            var button = new LinearLayout(this);
            button.setOnClickListener(v -> {
                layout.removeAllViews();
                layout.addView(searchField());
            });
            var glyph = new android.widget.ImageView(this);
            glyph.setContentDescription("搜索");
            button.addView(glyph, new LinearLayout.LayoutParams(110, 110));
            layout.addView(button, new LinearLayout.LayoutParams(-2, -2));
            setContentView(layout);
            return;
        }
        if (scenario != null && scenario.startsWith("row")) {
            cardList(layout, scenario);
            setContentView(layout);
            return;
        }
        if ("noteEditor".equals(scenario) || "pinInput".equals(scenario)) {
            noteEditor(layout, scenario);
            setContentView(layout);
            return;
        }
        if ("browse".equals(scenario) || "wrong".equals(scenario) || "complex".equals(scenario)
                || "nested".equals(scenario) || "locateOnly".equals(scenario) || "duplicate".equals(scenario)
                || "protectedTail".equals(scenario) || "policy".equals(scenario) || "stalled".equals(scenario)) {
            setContentView(layout);
            if ("complex".equals(scenario) || "protectedTail".equals(scenario)) {
                var holder = new android.widget.FrameLayout(this);
                for (int i = 0; i < 330; i++) {
                    var row = new TextView(this);
                    row.setText("内容 " + i);
                    holder.addView(row);
                }
                var last = new TextView(this);
                last.setText("protectedTail".equals(scenario) ? "请输入验证码" : "第 15 册");
                holder.addView(last);
                layout.addView(holder);
            } else {
                var update = new android.app.AlertDialog.Builder(this)
                    .setTitle("发现新版本")
                    .setMessage("policy".equals(scenario) ? "用户协议" : "试用新功能")
                    .setNegativeButton("稍后再说", (dialog, which) -> browse(layout, scenario))
                    .create();
                update.show();
            }
            return;
        }
        if ("osPermission".equals(scenario) && android.os.Build.VERSION.SDK_INT >= 33) {
            layout.postDelayed(() -> requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 31), 400);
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
                    // Only the test driver can stand in for the person completing verification.
                    // An elapsed timer does not mean that the prompt was seen or dismissed.
                    completeVerification = () -> {
                        layout.removeAllViews();
                        Runnable showSearch = () -> {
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
                        };
                        if (android.os.Build.VERSION.SDK_INT >= 34) {
                            var first = new Button(this);
                            first.setText("搜索图标");
                            first.setOnClickListener(c -> first.setText("错误入口"));
                            layout.addView(first);
                            var second = new Button(this);
                            second.setText("打开搜索");
                            second.setOnClickListener(c -> showSearch.run());
                            layout.addView(second);
                        } else showSearch.run();
                    };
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
            if ("delayedFilter".equals(scenario) || "liveList".equals(scenario) || "lateButton".equals(scenario) ||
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
                        if ("delayedFilter".equals(scenario)) {
                            status.setText("正在搜索…");
                            return;
                        }
                        if ("liveList".equals(scenario)) {
                            var list = new LinearLayout(PhoneFixtureActivity.this) {
                                @Override public CharSequence getAccessibilityClassName() { return "android.widget.ListView"; }
                            };
                            list.setImportantForAccessibility(android.view.View.IMPORTANT_FOR_ACCESSIBILITY_YES);
                            var title = new TextView(PhoneFixtureActivity.this);
                            title.setText("科幻小说选集");
                            title.setId(android.R.id.title);
                            list.addView(title);
                            layout.addView(list);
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
