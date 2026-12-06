using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;
using System.Runtime.InteropServices;

public static class Display
{
    const int Width = 320, Height = 240;
    static readonly Color Ink = Color.FromArgb(235, 244, 254);
    static readonly Color Muted = Color.FromArgb(161, 181, 202);
    static readonly Color Cyan = Color.FromArgb(94, 238, 210);
    static readonly Color Amber = Color.FromArgb(255, 195, 94);
    static readonly Color Panel = Color.FromArgb(26, 40, 56);

    static string Read(IDictionary data, string key) { return Convert.ToString(data[key]) ?? ""; }

    static void Label(Graphics g, string value, Rectangle area, int px, Color color, bool bold, bool center)
    {
        using (var font = new Font("Microsoft YaHei UI", px, bold ? FontStyle.Bold : FontStyle.Regular, GraphicsUnit.Pixel))
        using (var brush = new SolidBrush(color))
        using (var format = new StringFormat { Trimming = StringTrimming.EllipsisCharacter,
            FormatFlags = StringFormatFlags.LineLimit })
        {
            if (center) { format.Alignment = StringAlignment.Center; format.LineAlignment = StringAlignment.Center; }
            g.DrawString(value, font, brush, area, format);
        }
    }

    static void Fill(Graphics g, Color color, int x, int y, int width, int height)
    {
        using (var brush = new SolidBrush(color)) g.FillRectangle(brush, x, y, width, height);
    }

    public static byte[] Draw(IDictionary data, string preview)
    {
        using (var bitmap = new Bitmap(Width, Height, PixelFormat.Format32bppRgb))
        {
            using (var g = Graphics.FromImage(bitmap))
            {
                g.TextRenderingHint = TextRenderingHint.SingleBitPerPixelGridFit;
                g.Clear(Color.FromArgb(13, 23, 36));
                Fill(g, Cyan, 12, 16, 3, 17);
                string agent = Read(data, "agent");
                Label(g, agent, new Rectangle(19, 12, 156, 27), agent.Length > 14 ? 14 : 17, Ink, true, false);
                Fill(g, Panel, 179, 9, 129, 31);
                Label(g, Read(data, "status"), new Rectangle(184, 16, 121, 21), 15,
                    Convert.ToBoolean(data["warning"]) ? Amber : Cyan, true, false);

                bool voice = Convert.ToBoolean(data["voice"]);
                if (voice)
                {
                    Label(g, Read(data, "project"), new Rectangle(12, 48, 296, 20), 13, Muted, false, false);
                    Label(g, Read(data, "chat"), new Rectangle(12, 70, 296, 22), 16, Ink, true, false);
                    Label(g, Read(data, "summary"), new Rectangle(12, 101, 296, 86), 16, Ink, false, false);
                }
                else
                {
                    Fill(g, Panel, 12, 48, 112, 137);
                    Label(g, Read(data, "project"), new Rectangle(18, 54, 100, 34), 13, Muted, false, false);
                    Label(g, Read(data, "chat"), new Rectangle(18, 90, 100, 68), 15, Ink, true, false);
                    Label(g, Read(data, "progress"), new Rectangle(18, 161, 98, 21), 14, Cyan, true, false);
                    int y = 49;
                    foreach (IDictionary step in (IEnumerable)data["steps"])
                    {
                        string status = Read(step, "status");
                        Color color = status == "pending" ? Muted : Cyan;
                        if (y < 95) Fill(g, Panel, 139, y + 10, 2, 29);
                        Fill(g, color, 136, y + 7, 8, 8);
                        Label(g, Read(step, "text"), new Rectangle(149, y, 159, 22), 14, Ink,
                            status == "inProgress", false);
                        y += 25;
                    }
                    Label(g, Read(data, "summary"), new Rectangle(134, y + 4, 174, 181 - y), 14, Ink, false, false);
                }
                string primary = Read(data, "primary"), secondary = Read(data, "secondary");
                if (primary != "")
                {
                    Fill(g, Cyan, 12, 199, 144, 30);
                    Label(g, primary, new Rectangle(12, 199, 144, 30), 15, Color.FromArgb(9, 28, 37), true, true);
                }
                else Label(g, Read(data, "hint"), new Rectangle(12, 203, 296, 22), 13, Muted, false, false);
                if (secondary != "")
                {
                    Fill(g, Panel, 166, 199, 142, 30);
                    Label(g, secondary, new Rectangle(166, 199, 142, 30), 14, Ink, true, true);
                }
            }

            if (!String.IsNullOrEmpty(preview)) bitmap.Save(preview, ImageFormat.Png);
            return Encode(bitmap);
        }
    }

    static byte[] Encode(Bitmap bitmap)
    {
        var data = bitmap.LockBits(new Rectangle(0, 0, Width, Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb);
        try
        {
            var row = new byte[Width * 4];
            var output = new List<byte>();
            int previous = 0, count = 0;
            for (int y = 0; y < Height; y++)
            {
                Marshal.Copy(IntPtr.Add(data.Scan0, y * data.Stride), row, 0, row.Length);
                for (int x = 0; x < row.Length; x += 4)
                {
                    int color = ((row[x + 2] >> 3) << 11) | ((row[x + 1] >> 2) << 5) | (row[x] >> 3);
                    if (count > 0 && (color != previous || count == 255))
                    {
                        output.Add((byte)count);
                        output.Add((byte)previous);
                        output.Add((byte)(previous >> 8));
                        count = 0;
                    }
                    previous = color;
                    count++;
                }
            }
            output.Add((byte)count);
            output.Add((byte)previous);
            output.Add((byte)(previous >> 8));
            return output.ToArray();
        }
        finally { bitmap.UnlockBits(data); }
    }
}
