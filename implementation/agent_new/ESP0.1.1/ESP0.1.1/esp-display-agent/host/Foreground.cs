using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Windows.Automation;
using System.Windows.Forms;

public static class Foreground
{
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr handle, out uint pid);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
    [DllImport("kernel32.dll")] static extern bool AttachConsole(uint pid);
    [DllImport("kernel32.dll")] static extern bool FreeConsole();
    [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern uint GetConsoleTitle(System.Text.StringBuilder title, uint length);

    // Only the separate probe process runs this. Never attach the serial/clipboard bridge
    // to a user's console. Neither console input nor its text buffer is read.
    public static object ClaudeBinding(long window, string tabTitle, string terminalKey)
    {
        var hwnd = new IntPtr(window);
        if (hwnd == IntPtr.Zero || hwnd != GetForegroundWindow()) return null;
        Dictionary<string, object> found = null;
        int desktopSession;
        using (var self = Process.GetCurrentProcess()) desktopSession = self.SessionId;
        FreeConsole();
        foreach (var p in Process.GetProcessesByName("claude")) using (p)
        {
            try
            {
                if (p.SessionId != desktopSession || !AttachConsole((uint)p.Id)) continue;
                try
                {
                    var console = GetConsoleWindow();
                    if (console == IntPtr.Zero) continue;
                    if (console != hwnd)
                    {
                        if (GetAncestor(console, 3 /* GA_ROOTOWNER */) != hwnd) continue;
                        var title = new System.Text.StringBuilder(4096);
                        if (GetConsoleTitle(title, (uint)title.Capacity) == 0 || title.ToString() != tabTitle) continue;
                    }
                    if (found != null) return null; // Same title and window: don't guess the session.
                    found = new Dictionary<string, object> { { "pid", p.Id },
                        { "start", p.StartTime.ToUniversalTime().ToFileTimeUtc().ToString(System.Globalization.CultureInfo.InvariantCulture) } };
                }
                finally { FreeConsole(); }
            }
            catch (InvalidOperationException) { } // exited while checking
            catch (System.ComponentModel.Win32Exception) { }
        }
        if (found == null || hwnd != GetForegroundWindow()) return null;
        if (terminalKey != "console")
        {
            var root = AutomationElement.FromHandle(hwnd);
            var items = root.FindAll(TreeScope.Descendants,
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.TabItem));
            // An inactive tab can have an identical title in the same Terminal window.
            // The selected tab must still be the one requested when this probe started.
            var tab = Unique(items.Cast<AutomationElement>().Where(t => t.Current.Name == tabTitle));
            if (tab == null || !Selected(tab) || String.Join(".", tab.GetRuntimeId()) != terminalKey) return null;
        }
        return hwnd == GetForegroundWindow() ? found : null;
    }

    static string Read(IDictionary map, string key) { return Convert.ToString(map[key]) ?? ""; }
    static bool Match(string value, string pattern)
    {
        return pattern.Length > 0 && Regex.IsMatch(value ?? "", pattern, RegexOptions.IgnoreCase, TimeSpan.FromMilliseconds(50));
    }

    class Context
    {
        public readonly Dictionary<string, object> Info = new Dictionary<string, object>();
        public AutomationElement Composer, Send;
    }

    static AutomationElement Unique(IEnumerable<AutomationElement> nodes)
    {
        var matches = nodes.Take(2).ToArray();
        return matches.Length == 1 ? matches[0] : null;
    }

    internal static IEnumerable<AutomationElement> VisibleDescendants(AutomationElement root, bool stopAtDocuments = false)
    {
        var walker = TreeWalker.ControlViewWalker;
        var queue = new Queue<AutomationElement>();
        queue.Enqueue(root);
        for (int visited = 0; queue.Count > 0 && visited < 650; visited++)
        {
            var parent = queue.Dequeue();
            if (parent != root && !parent.Current.IsOffscreen) yield return parent;
            if (stopAtDocuments && parent.Current.ControlType == ControlType.Document) continue;
            for (var child = walker.GetFirstChild(parent); child != null && queue.Count < 650;
                 child = walker.GetNextSibling(child)) queue.Enqueue(child);
        }
    }

    static bool Selected(AutomationElement node)
    {
        object item;
        return node.TryGetCurrentPattern(SelectionItemPattern.Pattern, out item) &&
            ((SelectionItemPattern)item).Current.IsSelected;
    }

    static bool Named(AutomationElement node, IDictionary rule, string key)
    {
        return Match(node.Current.AutomationId, Read(rule, key)) || Match(node.Current.Name, Read(rule, key));
    }

    static Uri ChatGptPage(AutomationElement doc)
    {
        object pattern;
        Uri uri;
        if (doc == null || !doc.TryGetCurrentPattern(ValuePattern.Pattern, out pattern) ||
            !Uri.TryCreate(((ValuePattern)pattern).Current.Value, UriKind.Absolute, out uri)) return null;
        if (uri.Scheme != Uri.UriSchemeHttps || !uri.IsDefaultPort || uri.UserInfo.Length != 0) return null;
        return uri.Host == "chatgpt.com" || uri.Host == "www.chatgpt.com" || uri.Host == "chat.openai.com" ? uri : null;
    }

    static bool HasChatControl(AutomationElement doc, ControlType role, string id, params string[] names)
    {
        var labels = names.Select(n => (Condition)new PropertyCondition(AutomationElement.NameProperty, n)).ToList();
        labels.Add(new PropertyCondition(AutomationElement.AutomationIdProperty, id));
        return doc.FindFirst(TreeScope.Descendants, new AndCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty, role),
            new PropertyCondition(AutomationElement.IsOffscreenProperty, false),
            new PropertyCondition(AutomationElement.IsEnabledProperty, true), new OrCondition(labels.ToArray()))) != null;
    }

    static Context ReadChatGpt(IntPtr hwnd, AutomationElement root, string process, string windowTitle)
    {
        bool desktop = process.Equals("ChatGPT", StringComparison.OrdinalIgnoreCase);
        var result = new Context();
        // Stop at the document boundary: a nested chatgpt.com iframe, tab caption or
        // text in an unrelated browser page isn't evidence that ChatGPT is the active page.
        var doc = Unique(VisibleDescendants(root, true).Where(n => n.Current.ControlType == ControlType.Document));
        var page = ChatGptPage(doc);
        if (!desktop && page == null) return result;
        string title = doc == null ? "" : doc.Current.Name;
        if (desktop && (String.IsNullOrWhiteSpace(title) || title == "ChatGPT")) title = windowTitle;
        title = Regex.Replace(title ?? "", @"^ChatGPT\s*[-–—|]\s*|\s*[-–—|]\s*ChatGPT$", "", RegexOptions.IgnoreCase).Trim();
        bool titled = title.Length != 0 && !title.Equals("ChatGPT", StringComparison.OrdinalIgnoreCase);
        var chat = page == null ? null : Regex.Match(page.AbsolutePath,
            @"/c/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})/?$", RegexOptions.IgnoreCase);
        bool bound = chat != null && chat.Success;
        result.Info["agent"] = "chatgpt";
        result.Info["window"] = hwnd.ToInt64().ToString();
        result.Info["project"] = desktop ? "桌面版" : "网页版";
        result.Info["chat"] = titled ? title : bound ? "当前对话" : "当前窗口";
        result.Info["canSend"] = false;
        // A desktop window (or a new chat) need not expose a stable conversation ID.
        // Still display the app, but don't enable any action against a guessed chat.
        if (bound) result.Info["chatKey"] = "chatgpt:" + chat.Groups[1].Value.ToLowerInvariant();
        bool busy = doc != null && HasChatControl(doc, ControlType.Button, "stop-button",
            "Stop generating", "Stop streaming", "Stop response", "停止生成", "停止回答", "停止响应");
        bool ready = !busy && doc != null && HasChatControl(doc, ControlType.Edit, "prompt-textarea",
            "Message ChatGPT", "Ask anything", "询问任何问题", "向 ChatGPT 发送消息");
        result.Info["status"] = busy ? "running" : ready ? "idle" : "recognized";
        result.Info["summary"] = busy ? "ChatGPT 正在回复" : ready ? "等待输入消息" : "已识别 ChatGPT 窗口";
        return result;
    }

    static Context ReadCodexDesktop(IntPtr hwnd, AutomationElement root)
    {
        var result = new Context();
        result.Info["agent"] = "codex";
        result.Info["codexDesktop"] = true;
        result.Info["window"] = hwnd.ToInt64().ToString();
        result.Info["status"] = "recognized";
        var doc = Unique(VisibleDescendants(root, true).Where(n => n.Current.ControlType == ControlType.Document));
        if (doc == null || String.IsNullOrWhiteSpace(doc.Current.Name))
        {
            result.Info["summary"] = "请打开要跟踪的 Codex 聊天";
            return result;
        }
        result.Info["chat"] = doc.Current.Name.Trim();
        result.Info["chatKey"] = "codex-desktop:" + doc.Current.Name.Trim();
        return result;
    }

    static Context ReadContext(IEnumerable rules)
    {
        var result = new Context();
        var hwnd = GetForegroundWindow();
        if (hwnd == IntPtr.Zero) return result;
        uint pid;
        GetWindowThreadProcessId(hwnd, out pid);
        if (pid == 0) return result;
        string process;
        bool codexDesktop = false;
        using (var proc = Process.GetProcessById((int)pid))
        {
            process = proc.ProcessName;
            if (process.Equals("ChatGPT", StringComparison.OrdinalIgnoreCase))
            {
                try
                {
                    codexDesktop = Regex.IsMatch(proc.MainModule.FileName,
                        @"\\WindowsApps\\OpenAI\.Codex_[^\\]+\\app\\ChatGPT\.exe$", RegexOptions.IgnoreCase);
                }
                catch (System.ComponentModel.Win32Exception) { }
            }
        }
        var root = AutomationElement.FromHandle(hwnd);
        if (codexDesktop)
        {
            var codex = ReadCodexDesktop(hwnd, root);
            return hwnd == GetForegroundWindow() ? codex : new Context();
        }
        string title = root.Current.Name;
        var terminal = Match(process, "^(WindowsTerminal|OpenConsole|conhost)$");
        bool allowClaudeTerminal = false;
        IDictionary rule = null;
        foreach (IDictionary candidate in rules)
        {
            if (!Match(process, Read(candidate, "process"))) continue;
            if (terminal && Read(candidate, "agent") == "claude") allowClaudeTerminal = true;
            string titlePattern = Read(candidate, "title");
            if (rule == null && (titlePattern.Length == 0 || Match(title, titlePattern))) rule = candidate;
        }
        if (rule == null && !allowClaudeTerminal) return result;
        if (rule != null && Read(rule, "agent") == "chatgpt")
        {
            var chatGpt = ReadChatGpt(hwnd, root, process, title);
            return hwnd == GetForegroundWindow() ? chatGpt : new Context();
        }
        var nodes = VisibleDescendants(root).ToArray();
        if (allowClaudeTerminal && (rule == null || Read(rule, "agent") == "claude"))
        {
            var tabs = nodes.Where(n => n.Current.ControlType == ControlType.TabItem).ToArray();
            var tab = Unique(tabs.Where(Selected));
            if (tab == null && process.Equals("WindowsTerminal", StringComparison.OrdinalIgnoreCase)) return result;
            string tabTitle = tab == null ? title : tab.Current.Name;
            // The launcher's pinned UUID still uses its existing hook-based source.
            if (rule == null || tab == null || !Match(tabTitle, @"^Claude Code [0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$"))
            {
                result.Info["window"] = hwnd.ToInt64().ToString();
                result.Info["terminalKey"] = tab == null ? "console" : String.Join(".", tab.GetRuntimeId());
                result.Info["tabTitle"] = tabTitle;
                return hwnd == GetForegroundWindow() ? result : new Context();
            }
        }
        if (rule == null) return result;
        result.Info["agent"] = Read(rule, "agent");
        result.Info["window"] = hwnd.ToInt64().ToString();
        var selected = Unique(nodes.Where(node => Named(node, rule, "chat") && Selected(node) &&
            (terminal ? node.Current.ControlType == ControlType.TabItem : node.Current.ControlType == ControlType.ListItem ||
            node.Current.ControlType == ControlType.TreeItem || node.Current.ControlType == ControlType.DataItem)));
        if (selected == null)
        {
            result.Info["summary"] = "此客户端未公开选中的会话";
            return result;
        }
        result.Info["chat"] = selected.Current.Name;
        string identity = selected.Current.AutomationId + "|" + String.Join(".", selected.GetRuntimeId());
        result.Info["chatKey"] = identity + "|" + selected.Current.Name;
        var project = Unique(nodes.Where(node => Named(node, rule, "project") && Selected(node)));
        if (project != null) result.Info["project"] = project.Current.Name;
        var summaries = nodes.Where(node => Named(node, rule, "assistant")).ToArray();
        if (summaries.Length > 0 && summaries.Length < 100)
        {
            var message = summaries.Last();
            object pattern;
            string summary = message.TryGetCurrentPattern(TextPattern.Pattern, out pattern)
                ? ((TextPattern)pattern).DocumentRange.GetText(800) : message.Current.Name;
            result.Info["summary"] = summary;
            result.Info["messageKey"] = String.Join(".", message.GetRuntimeId()) + "|" + summary;
        }
        bool busy = nodes.Any(node => node.Current.IsEnabled && Named(node, rule, "busy"));
        bool approval = nodes.Any(node => node.Current.IsEnabled && Named(node, rule, "approval"));
        result.Info["approval"] = approval;
        result.Composer = Unique(nodes.Where(node => node.Current.ControlType == ControlType.Edit &&
            node.Current.IsEnabled && Named(node, rule, "composer") &&
            node.GetCurrentPropertyValue(AutomationElement.IsValuePatternAvailableProperty).Equals(true)));
        result.Send = Unique(nodes.Where(node => node.Current.ControlType == ControlType.Button &&
            Named(node, rule, "send") &&
            node.GetCurrentPropertyValue(AutomationElement.IsInvokePatternAvailableProperty).Equals(true)));
        result.Info["status"] = approval ? "waiting" : busy ? "running"
            : result.Composer != null && result.Send != null ? "idle" : "unknown";
        result.Info["canSend"] = !approval && !busy && result.Composer != null && result.Send != null;
        if (hwnd != GetForegroundWindow()) return new Context();
        return result;
    }

    public static object Snapshot(IEnumerable rules)
    {
        try { return ReadContext(rules).Info; }
        catch (ElementNotAvailableException) { return new Dictionary<string, object>(); }
        catch (ArgumentException) { return new Dictionary<string, object>(); }
    }

    static bool SameTarget(Context context, IDictionary target)
    {
        return Read(context.Info, "agent") == Read(target, "agent")
            && Read(context.Info, "window") == Read(target, "window")
            && Read(context.Info, "chatKey") == Read(target, "chatKey")
            && Read(target, "chatKey").Length > 0;
    }

    public static string Submit(IEnumerable rules, IDictionary target, string text)
    {
        var current = ReadContext(rules);
        if (!SameTarget(current, target) || !Convert.ToBoolean(current.Info["canSend"])) return "changed";
        var composer = (ValuePattern)current.Composer.GetCurrentPattern(ValuePattern.Pattern);
        if (composer.Current.IsReadOnly || !String.IsNullOrWhiteSpace(composer.Current.Value)) return "occupied";
        composer.SetValue(text);
        // Setting the value can refresh controls. Revalidate the chat and the exact draft before invoking Send.
        var updated = ReadContext(rules);
        if (!SameTarget(updated, target) || !Convert.ToBoolean(updated.Info["canSend"]) ||
            !updated.Send.Current.IsEnabled ||
            ((ValuePattern)updated.Composer.GetCurrentPattern(ValuePattern.Pattern)).Current.Value != text) return "draft";
        ((InvokePattern)updated.Send.GetCurrentPattern(InvokePattern.Pattern)).Invoke();
        return "sent";
    }

    public static string Copy(IEnumerable rules, IDictionary target, string text)
    {
        var current = ReadContext(rules);
        if (Convert.ToBoolean(target["nativeClaude"]))
        {
            // The caller just checked the live session ID. Before touching the clipboard,
            // recheck the foreground tab. This path never writes into a terminal.
            if (Read(target, "terminalKey").Length == 0 || Read(current.Info, "terminalKey") != Read(target, "terminalKey") ||
                Read(current.Info, "window") != Read(target, "window") || Read(current.Info, "tabTitle") != Read(target, "tabTitle")) return "changed";
        }
        else if (!SameTarget(current, target)) return "changed";
        Clipboard.SetText(text);
        return "copied";
    }
}
