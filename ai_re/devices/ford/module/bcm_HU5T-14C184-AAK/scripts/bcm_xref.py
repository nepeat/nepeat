"""List functions in the BCM decompile that mention each token: xref.py token..."""
import sys,re,os
t=open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'../analysis/all.c')).read().split('\n=== ')[1:]
for q in sys.argv[1:]:
    hits=[]
    for f in t:
        ls=[l.strip() for l in f.split('\n')[1:] if q in l]
        if ls: hits.append((f[:8],ls))
    print('##',q)
    for a,ls in hits: print('  ',a,' | '.join(ls)[:230])
