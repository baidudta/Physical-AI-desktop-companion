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

    static IEnumerable<AutomationElement> VisibleDescendants(AutomationElement root)
    {
        var walker = TreeWalker.ControlViewWalker;
        var queue = new Queue<AutomationElement>();
        queue.Enqueue(root);
        for (int visited = 0; queue.Count > 0 && visited < 650; visited++)
        {
            var parent = queue.Dequeue();
            if (parent != root && !parent.Current.IsOffscreen) yield return parent;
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

    static Context ReadContext(IEnumerable rules)
    {
        var result = new Context();
        var hwnd = GetForegroundWindow();
        if (hwnd == IntPtr.Zero) return result;
        uint pid;
        GetWindowThreadProcessId(hwnd, out pid);
        if (pid == 0) return result;
        string process;
        using (var proc = Process.GetProcessById((int)pid)) process = proc.ProcessName;
        var root = AutomationElement.FromHandle(hwnd);
        string title = root.Current.Name;
        IDictionary rule = null;
        foreach (IDictionary candidate in rules)
        {
            if (!Match(process, Read(candidate, "process"))) continue;
            string titlePattern = Read(candidate, "title");
            if (titlePattern.Length > 0 && !Match(title, titlePattern)) continue;
            rule = candidate;
            break;
        }
        if (rule == null) return result;
        result.Info["agent"] = Read(rule, "agent");
        result.Info["window"] = hwnd.ToInt64().ToString();
        var nodes = VisibleDescendants(root).ToArray();
        var terminal = Match(process, "^(WindowsTerminal|OpenConsole|conhost)$");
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
        if (!SameTarget(ReadContext(rules), target)) return "changed";
        Clipboard.SetText(text);
        return "copied";
    }
}
