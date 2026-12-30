import {Component, type ReactNode} from "react";
import {failure, report, type ModuleName} from "../../src/core/eventBus";

type Props = {module:ModuleName; bn:boolean; children:ReactNode};

/** Remount only the affected widget. Never replay a failed form mutation. */
export class ModuleErrorBoundary extends Component<Props,{failed:boolean}> {
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  componentDidCatch(){report(failure(this.props.module));}
  render(){
    if(!this.state.failed)return this.props.children;
    const {bn}=this.props;
    return <div className="jbd-empty" role="status">
      <span>{bn?"এই অংশের তথ্য এখন পাওয়া যাচ্ছে না।":"This section is temporarily unavailable."}</span>{" "}
      <button type="button" className="jbd-pill" onClick={()=>this.setState({failed:false})}>{bn?"আবার চেষ্টা করুন":"Retry"}</button>
    </div>;
  }
}
