'use strict';
/* Sets the .exe icon and version info without Wine/rcedit, so Windows builds also work from Linux/macOS. */
const fs = require('fs'), path = require('path');
exports.default = async function (ctx) {
  if (ctx.electronPlatformName !== 'win32') return;
  const ResEdit = await import('resedit');
  const { ProductName, version } = { ProductName: ctx.packager.appInfo.productName, version: ctx.packager.appInfo.version };
  const exe = path.join(ctx.appOutDir, ctx.packager.appInfo.productFilename + '.exe');
  const pe = ResEdit.NtExecutable.from(fs.readFileSync(exe));
  const res = ResEdit.NtExecutableResource.from(pe);
  const ico = ResEdit.Data.IconFile.from(fs.readFileSync(path.join(__dirname, 'icon.ico')));
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, 1, 1033, ico.icons.map(i => i.data));
  const vi = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0];
  const v = String(version).split('.').map(n => parseInt(n, 10) || 0); while (v.length < 4) v.push(0);
  vi.setFileVersion(v[0], v[1], v[2], v[3], 1033); vi.setProductVersion(v[0], v[1], v[2], v[3], 1033);
  vi.setStringValues({ lang: 1033, codepage: 1200 }, { ProductName, FileDescription: ProductName, InternalName: ProductName, OriginalFilename: ProductName + '.exe', ProductVersion: version, FileVersion: version });
  vi.outputToResourceEntries(res.entries);
  res.outputResource(pe);
  fs.writeFileSync(exe, Buffer.from(pe.generate()));
};
