#!/bin/sh
# Fetches what the reader opens at run time into the folder given: ONNX Runtime, PDFium and the models.
set -eu
to="${1:?folder}"
hub=https://huggingface.co/PaddlePaddle

fetch() {
	[ -f "$to/$1" ] || curl --fail --silent --show-error --location --retry 3 --output "$to/$1" "$2"
	echo "$3  $to/$1" | sha256sum --check --quiet
}

mkdir -p "$to"
fetch onnxruntime.tgz https://github.com/microsoft/onnxruntime/releases/download/v1.32.0/onnxruntime-linux-x64-1.32.0.tgz \
	bb169b7e374731730d2ae406fb39de7be4b315f413a9132efe896261c31bb503
fetch pdfium.tgz https://github.com/bblanchon/pdfium-binaries/releases/download/chromium%2F8230/pdfium-linux-x64.tgz \
	c6574db9540041abed514ec5ab51a764a281b9c36bee764b81397ac39ead63a8
# PP-OCRv6 small: finds the lines, reads them, and knows its letters. The last one sees which way up a page is.
fetch det.onnx "$hub/PP-OCRv6_small_det_onnx/resolve/28fe5895c24fd108c19eb3e8479f4ab385fbfc62/inference.onnx" \
	d73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e
fetch rec.onnx "$hub/PP-OCRv6_small_rec_onnx/resolve/b8f84f0b80c529de40b4fbb3544b84fa7233a513/inference.onnx" \
	5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634
fetch dict.txt https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/b03f46425e8ff4442b268ce449e3eef758146cd4/ppocr/utils/dict/ppocrv6_dict.txt \
	b5f2bfe2bdd9448429e3e82b51c789775d9b42f2403d082b00662eb77e401c5d
fetch turn.onnx "$hub/PP-LCNet_x1_0_doc_ori_onnx/resolve/7330ab7039123e46af2dc03154b9969aa412c61d/inference.onnx" \
	af9a0a4f317ff0709ce752067807f819cb15d883f8ecad89f28df1c6ee2d9c92
# U2-Net small (Xuebin Qin and others, Apache 2.0): sees where a paper lies in a photo.
fetch front.onnx https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx \
	309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8
tar --extract --gzip --file "$to/onnxruntime.tgz" --directory "$to" --strip-components 2 onnxruntime-linux-x64-1.32.0/lib/libonnxruntime.so.1.32.0
mv "$to/libonnxruntime.so.1.32.0" "$to/libonnxruntime.so"
tar --extract --gzip --file "$to/pdfium.tgz" --directory "$to" --strip-components 1 lib/libpdfium.so
