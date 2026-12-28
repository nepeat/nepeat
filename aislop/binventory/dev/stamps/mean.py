"""Averages the weights of networks from one run, which reads steadier than each of them. Usage: mean.py OUT.onnx IN.onnx..."""
import sys

import numpy as np
import onnx
from onnx import numpy_helper

out, *names = sys.argv[1:]
models = [onnx.load(name) for name in names]
for i, weight in enumerate(models[0].graph.initializer):
    if weight.data_type == onnx.TensorProto.FLOAT:
        mean = np.mean([numpy_helper.to_array(model.graph.initializer[i]) for model in models], 0, np.float32)
        weight.CopyFrom(numpy_helper.from_array(mean, weight.name))
onnx.save(models[0], out)
