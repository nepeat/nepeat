// Asks Apple's asset service to remove downloaded model sets, which works with
// SIP on. Derived from Sources/UAF/UAF.m in RemoveMacAI 1.5.0; see LICENSE.
//
// Usage: remove-models [--dry-run] <asset set> <asset type> [...]
#import <Foundation/Foundation.h>
#import <dlfcn.h>

static NSString *const kFramework =
    @"/System/Library/PrivateFrameworks/UnifiedAssetFramework.framework/UnifiedAssetFramework";

@interface NSObject (UAFPrivate)
+ (id)defaultManager;
+ (NSXPCInterface *)defaultInterface;
+ (id)generateInformationWithError:(NSError **)error;
- (id)getAssetSet:(NSString *)name;
- (NSString *)autoAssetType;
- (void)operationWithConfig:(NSDictionary *)config completion:(void (^)(NSError *))completion;
@end

// Bytes on disk by asset type, or nil when macOS no longer answers this way.
static NSDictionary<NSString *, NSNumber *> *Inventory(void) {
  Class manager = NSClassFromString(@"UAFAssetSetManager");
  if (![manager respondsToSelector:@selector(generateInformationWithError:)]) return nil;
  id info = [manager generateInformationWithError:nil];
  if ([info isKindOfClass:NSString.class])
    info = [NSJSONSerialization JSONObjectWithData:[info dataUsingEncoding:NSUTF8StringEncoding]
                                           options:0
                                             error:nil];
  if (![info isKindOfClass:NSDictionary.class] || !info[@"SystemAssets"]) return nil;
  NSMutableDictionary *bytes = [NSMutableDictionary dictionary];
  for (NSDictionary *asset in info[@"SystemAssets"]) {
    NSString *type = asset[@"metadata"][@"AssetType"];
    if (!type || ![asset[@"isPresentOnDevice"] boolValue]) continue;
    id size = asset[@"metadata"][@"com.apple.UnifiedAssetFramework.UnarchivedSize"]
                  ?: asset[@"metadata"][@"_UnarchivedSize"];
    bytes[type] = @([bytes[type] longLongValue] + [size longLongValue]);
  }
  return bytes;
}

static NSString *AssetType(NSString *set) {
  Class manager = NSClassFromString(@"UAFConfigurationManager");
  if (![manager respondsToSelector:@selector(defaultManager)]) return nil;
  id config = [manager defaultManager];
  if (![config respondsToSelector:@selector(getAssetSet:)]) return nil;
  id found = [config getAssetSet:set];
  return [found respondsToSelector:@selector(autoAssetType)] ? [found autoAssetType] : nil;
}

static NSError *Reset(NSString *service, NSString *set) {
  NSXPCConnection *connection = [[NSXPCConnection alloc] initWithMachServiceName:service options:0];
  connection.remoteObjectInterface =
      [NSClassFromString(@"UAFXPCProxyServiceInterface") defaultInterface];
  [connection resume];
  dispatch_semaphore_t done = dispatch_semaphore_create(0);
  __block NSError *result = nil;
  void (^finish)(NSError *) = ^(NSError *error) {
    result = error;
    dispatch_semaphore_signal(done);
  };
  // The service reads a missing AssetSets list as every set, so always send one.
  [[connection remoteObjectProxyWithErrorHandler:finish]
      operationWithConfig:@{@"Operation" : @"ResetAssetSets", @"AssetSets" : @[ set ]}
               completion:finish];
  if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 60 * NSEC_PER_SEC)))
    return [NSError errorWithDomain:@"remove-models"
                               code:1
                           userInfo:@{NSLocalizedDescriptionKey : @"no answer in 60 seconds"}];
  [connection invalidate];
  return result;
}

int main(void) {
  @autoreleasepool {
    NSMutableArray<NSString *> *args = [NSProcessInfo.processInfo.arguments mutableCopy];
    [args removeObjectAtIndex:0];
    BOOL dryRun = [args.firstObject isEqualToString:@"--dry-run"];
    if (dryRun) [args removeObjectAtIndex:0];
    if (args.count == 0 || args.count % 2) {
      fprintf(stderr, "usage: remove-models [--dry-run] <asset set> <asset type> [...]\n");
      return 2;
    }

    dlopen(kFramework.fileSystemRepresentation, RTLD_NOW);
    NSDictionary *bytes = Inventory();
    if (!bytes) {
      fprintf(stderr, "Apple's asset service did not list its models; nothing was removed.\n");
      return 1;
    }

    int status = 0;
    for (NSUInteger i = 0; i < args.count; i += 2) {
      NSString *set = args[i], *type = args[i + 1];
      if (!bytes[type]) continue;
      double gb = [bytes[type] longLongValue] / 1e9;
      if (![AssetType(set) isEqualToString:type]) {
        fprintf(stderr, "%s is not %s on this macOS; left alone.\n", set.UTF8String, type.UTF8String);
        status = 1;
        continue;
      }
      if (dryRun) {
        printf("would remove %s (%.2f GB)\n", type.UTF8String, gb);
        continue;
      }
      NSError *error = Reset(@"com.apple.siri.uaf.subscription.service", set);
      // From macOS 27.3 that service only takes Apple-signed clients. The
      // per-user one passes the same request on to it.
      if ([error.domain isEqualToString:NSCocoaErrorDomain] &&
          (error.code == NSXPCConnectionInterrupted || error.code == NSXPCConnectionInvalid))
        error = Reset(@"com.apple.siri.uaf.service", set);
      if (error) {
        fprintf(stderr, "%s was not removed: %s\n", type.UTF8String,
                error.localizedDescription.UTF8String);
        status = 1;
      } else {
        printf("removed %s (%.2f GB); macOS frees the space on its own schedule\n",
               type.UTF8String, gb);
      }
    }
    return status;
  }
}
