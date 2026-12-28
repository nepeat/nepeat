#!/bin/sh
# Gets the fonts that the drawings use. All are under the SIL Open Font License. Those in dots/ are made of dots.
set -eu
cd "$(dirname "$0")"
mkdir -p fonts/dots
google=google/fonts/d50d12f162efc7bde4ce60f64b03949c56c9f317/ofl
while read -r sum path name; do
  [ -f "fonts/$name" ] || curl -fsSL --retry 3 "https://raw.githubusercontent.com/$path" -o "fonts/$name"
  echo "$sum  fonts/$name" | sha256sum -c --quiet -
done <<LIST
46d8b9a5f4b38fc9d30f3cdd676d4c6f78a9bef949bb1a8304216cc731eb87f8 $google/anonymouspro/AnonymousPro-Regular.ttf AnonymousPro-Regular.ttf
b98cb96cc8a6206dae08c063d60902df7e6d40f86139ebdb97256704253c9c69 $google/b612mono/B612Mono-Regular.ttf B612Mono-Regular.ttf
95aa02c7c43096e0dd44d787ba6216864a67157e402adab59b35572e0c1577ea $google/barlow/Barlow-Regular.ttf Barlow-Regular.ttf
262bd143292ce479ee0cd09a42b47ab173fca8e9c6eb5ed0b5c8a845bc371d17 $google/barlowcondensed/BarlowCondensed-Medium.ttf BarlowCondensed-Medium.ttf
96a36a00079058684982f61ee334323f8b501d7b68dcecd6049a4f9177e3a62c $google/cutivemono/CutiveMono-Regular.ttf CutiveMono-Regular.ttf
55b4c98f123daebb3ed27947ba47b2af00554fc6284d639a540bcef5e6258ad2 $google/dmmono/DMMono-Regular.ttf DMMono-Regular.ttf
6a3412f058c7d8dfd9170c41e85ade48e5156ecb89356110ca57a0a27734af46 $google/ibmplexmono/IBMPlexMono-Regular.ttf IBMPlexMono-Regular.ttf
426350c298277f7f9d1a93956572799ca3d16e2d43e7f60eec8382bcd795ec30 $google/ibmplexsanscondensed/IBMPlexSansCondensed-Medium.ttf IBMPlexSansCondensed-Medium.ttf
49f230e10251608f0ae1a2ce46be768d7b9ddcbe5cdca2e9f6b762fcbce1ae4f $google/overpassmono/OverpassMono%5Bwght%5D.ttf OverpassMono.ttf
dcc671da93f7fc31f2e7a4a7c058c815c1eaec6a3d27792e18edff4d3bf539f0 $google/oxygenmono/OxygenMono-Regular.ttf OxygenMono-Regular.ttf
9ceab1f87414829af259c0f537573ae03ef7dd3147c0b27a36a1a0beb6732677 $google/sharetechmono/ShareTechMono-Regular.ttf ShareTechMono-Regular.ttf
cf4de751ada78ceac033dbe16a687742939995b77bc2a052ae17a4957958594d $google/vt323/VT323-Regular.ttf VT323-Regular.ttf
28f56e72f11c6cb8299e3e8dad399d93f1e0d227187625fb01691efc9cc639e7 Gissio/font_DotMatrix/238fc2626255fc1d56aae15980c9a83289919084/fonts/ttf/DotMatrixMono-Regular.ttf dots/DotMatrixMono-Regular.ttf
7b22e9609f457b09a7fe69b3416f21836240ae88722607b6e5e2ca444906083d r3dg0d/zerodot-font/97c1655cf9515f917e7f7b2ef64b34b8e4020c64/fonts/ttf/Zerodot-Regular.ttf dots/Zerodot-Regular.ttf
LIST
