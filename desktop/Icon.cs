using System;
using System.IO;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;

public static class TandemIcon
{
    static byte[] Frame(int size)
    {
        using (var bitmap = new Bitmap(size, size, PixelFormat.Format32bppArgb))
        using (var g = Graphics.FromImage(bitmap))
        using (var path = new GraphicsPath())
        using (var data = new MemoryStream())
        using (var background = new SolidBrush(Color.FromArgb(19, 19, 19)))
        using (var bottom = new SolidBrush(Color.FromArgb(160, 160, 160)))
        using (var left = new SolidBrush(Color.FromArgb(204, 204, 204)))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.PixelOffsetMode = PixelOffsetMode.Half;
            g.ScaleTransform(size/32f, size/32f);
            path.AddArc(0,0,14,14,180,90);
            path.AddArc(18,0,14,14,270,90);
            path.AddArc(18,18,14,14,0,90);
            path.AddArc(0,18,14,14,90,90);
            path.CloseFigure();
            g.FillPath(background, path);
            g.FillPolygon(bottom, new [] {new Point(4,20),new Point(9,17),new Point(16,20),
                                          new Point(23,17),new Point(28,20),new Point(16,26)});
            g.FillPolygon(Brushes.White, new [] {new Point(4,12),new Point(16,6),new Point(28,12),new Point(16,18)});
            g.FillPolygon(left, new [] {new Point(4,12),new Point(16,6),new Point(16,18)});
            bitmap.Save(data, ImageFormat.Png);
            return data.ToArray();
        }
    }

    public static void Write(string destination)
    {
        int[] sizes = {16, 20, 24, 32, 40, 48, 64, 96, 128, 256};
        var frames = Array.ConvertAll(sizes, Frame);
        using (var w = new BinaryWriter(File.Create(destination))) {
            w.Write((ushort)0);
            w.Write((ushort)1);
            w.Write((ushort)sizes.Length);
            int offset = 6 + 16*sizes.Length;
            for(int i = 0; i < sizes.Length; i++) {
                int n = sizes[i];
                w.Write((byte)n);
                w.Write((byte)n);
                w.Write((ushort)0);
                w.Write((ushort)1);
                w.Write((ushort)32);
                w.Write(frames[i].Length);
                w.Write(offset);
                offset += frames[i].Length;
            }
            foreach(byte[] frame in frames) w.Write(frame);
        }
    }
}
